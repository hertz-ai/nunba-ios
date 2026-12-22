/**
 * The native auth callbacks must always settle.
 *
 * Reproduced on a real device 2026-09-03: the Games hub renders "108+ games"
 * and then an indefinite spinner under "All Games" — still spinning after six
 * minutes. The catalogue is not the problem; GameHubScreen.fetchCatalog already
 * degrades to the local GAME_CONFIGS when the server returns nothing.
 *
 * The problem is upstream. getAccessToken/getUserId/getToken wrap
 * OnboardingModule callbacks in a Promise whose ONLY reject path is a
 * SYNCHRONOUS throw. When the native side accepts the call but never invokes
 * the callback — which is what an expired or absent session does — the promise
 * never settles. Every social request awaits getHeaders() -> getAccessToken(),
 * so the whole social surface hangs, setLoading(false) never runs, and the
 * spinner is forever. That violates the standing rule that a bounded operation
 * must have a timeout.
 *
 * These tests drive the never-calls-back case directly.
 */

jest.mock('react-native', () => ({
  NativeModules: {
    OnboardingModule: {
      // Deliberately accept the callback and never invoke it.
      getAccessToken: jest.fn(() => {}),
      getUser_id: jest.fn(() => {}),
    },
  },
}));

describe('apiHelpers — native callbacks that never fire', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** Resolve/reject tracker that never hangs the test runner itself. */
  function track(promise) {
    const state = { settled: false, value: undefined, error: undefined };
    promise.then(
      v => { state.settled = true; state.value = v; },
      e => { state.settled = true; state.error = e; },
    );
    return state;
  }

  test('getAccessToken settles instead of hanging forever', async () => {
    const { getAccessToken } = require('../js/shared/services/apiHelpers');
    const s = track(getAccessToken());

    await Promise.resolve();
    expect(s.settled).toBe(false); // still waiting on the native side

    jest.advanceTimersByTime(30000);
    await Promise.resolve();
    await Promise.resolve();

    expect(s.settled).toBe(true);
    expect(s.error).toBeUndefined(); // resolves, so callers degrade rather than throw
    expect(s.value == null).toBe(true);
  });

  test('getUserId settles instead of hanging forever', async () => {
    const { getUserId } = require('../js/shared/services/apiHelpers');
    const s = track(getUserId());

    jest.advanceTimersByTime(30000);
    await Promise.resolve();
    await Promise.resolve();

    expect(s.settled).toBe(true);
    expect(s.value == null).toBe(true);
  });

  test('getToken settles instead of hanging forever', async () => {
    const { getToken } = require('../js/shared/services/apiHelpers');
    const s = track(getToken());

    // getToken tries the access token, then falls back to the user id, so it
    // arms a second timer only after the first has resolved. Advance once per
    // hop, flushing microtasks in between, or the fallback's timer is never
    // created and the assertion tests the harness rather than the code.
    for (let hop = 0; hop < 2; hop++) {
      jest.advanceTimersByTime(30000);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    }

    expect(s.settled).toBe(true);
    expect(s.error).toBeUndefined();
    expect(s.value == null).toBe(true);
  });

  test('getAuthHeaders still produces usable headers with no token', async () => {
    const { getAuthHeaders } = require('../js/shared/services/apiHelpers');
    const s = track(getAuthHeaders());

    jest.advanceTimersByTime(30000);
    // The credential is chosen with the endpoint (#111): the resolver adds a
    // few microtask hops (AsyncStorage, the native lookup) but no timer, and
    // the token's timeout was started before it, synchronously.
    for (let i = 0; i < 20; i++) await Promise.resolve();

    expect(s.settled).toBe(true);
    expect(s.error).toBeUndefined();
    expect(s.value['Content-Type']).toBe('application/json');
    // "Bearer null" is a lie that the server would reject confusingly; with no
    // token the request should simply go out unauthenticated.
    expect(s.value.Authorization).toBeUndefined();
  });

  test('a callback that DOES fire is still used, and promptly', async () => {
    jest.resetModules();
    jest.doMock('react-native', () => ({
      NativeModules: {
        OnboardingModule: {
          getAccessToken: cb => cb('real-token'),
          getUser_id: cb => cb(4242),
        },
      },
    }));
    const { getAccessToken, getUserId, getAuthHeaders } =
      require('../js/shared/services/apiHelpers');

    await expect(getAccessToken()).resolves.toBe('real-token');
    await expect(getUserId()).resolves.toBe(4242);
    await expect(getAuthHeaders()).resolves.toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer real-token',
    });
  });
});
