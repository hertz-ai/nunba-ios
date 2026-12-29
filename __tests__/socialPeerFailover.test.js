/**
 * Social data lives on central; a discovered peer must never make a
 * signed-in user see a login or save error.
 *
 * The endpoint resolver is local-first: on a Wi-Fi with a Nunba desktop the
 * social base becomes that LAN node.  That node may be an older build without
 * the endpoint (404), may not have approved this phone (401/403 -- the
 * Hevolve -> HARTOS credential exchange is cloud-only by design), or may be
 * someone else's desktop.  Measured on a real phone: Encounters showed
 * "The server rejected your login" and "Couldn't save your sharing choice".
 *
 * Contract:
 *   - writes go to central only;
 *   - who the account is (/auth/me) is asked of central only;
 *   - a read the peer can't serve (401/403/404) is replayed once on central;
 *   - a read the peer serves, or a peer server fault, is not replayed;
 *   - a 401 from central itself is returned, never looped.
 *
 * Style follows bleEncounterApiDiscoverable.test.js: real socialApi,
 * mocked resolver + fetch, assert on the requests actually sent.
 */

jest.mock('react-native', () => ({
  NativeModules: {
    OnboardingModule: {
      getUser_id: (cb) => cb('test-user-id'),
      getAccessToken: (cb) => cb('test-token'),
      // No verified email -> the central exchange is not attempted, so a
      // central 401 stays a 401 (keeps these tests about _fetchSocial only).
      getAccountEmail: (cb) => cb(null),
    },
  },
  DeviceEventEmitter: { emit: jest.fn() },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn(),
}));

// GETs are cached for 30s; pass straight through so each test sees its fetch.
jest.mock('../js/shared/services/apiCache', () => {
  const wrap = (_key, _body, _ttl, fetcher) => fetcher();
  const bust = jest.fn();
  const bustAll = jest.fn();
  return { __esModule: true, default: { wrap, bust, bustAll }, wrap, bust, bustAll };
});

const LAN = 'http://192.168.31.26:5000';
const CENTRAL = 'https://azurekong.hertzai.com/api/social';

jest.mock('../js/shared/services/endpointResolver', () => ({
  __esModule: true,
  default: {
    getApiBaseUrl: jest.fn(),
    getApiBase: jest.fn(),
    getLastSource: jest.fn().mockReturnValue('lan'),
    invalidateCache: jest.fn(),
  },
}));

const endpointResolver = require('../js/shared/services/endpointResolver').default;
const { bleEncounterApi, authApi } = require('../js/shared/services/socialApi');

// Mirror the real resolver: a LAN peer comes with this phone's PeerLink-signed
// device credential; with no peer the account token is used against central.
const resolveTo = (url) => {
  endpointResolver.getApiBaseUrl.mockResolvedValue(url);
  endpointResolver.getApiBase.mockResolvedValue(
    url ? { url, source: 'lan', credential: 'peerlink-device-token' } : null,
  );
};

const reply = (status) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () =>
    Promise.resolve(status < 300 ? { success: true, data: { enabled: true } } : { error: 'Invalid or expired token' }),
});

// Route fetch by host so each test states what LAN and central answer.
const routeFetch = ({ lan, central }) =>
  jest.fn((url) => Promise.resolve(reply(url.startsWith(CENTRAL) ? central : lan)));

const socialCalls = () =>
  global.fetch.mock.calls.map(([url]) => url).filter((u) => u.includes('/api/social/'));
const centralInit = () => global.fetch.mock.calls.find(([u]) => u.startsWith(CENTRAL))[1];

afterEach(() => {
  jest.clearAllMocks();
  delete global.fetch;
});

describe('writes go to central only', () => {
  test('enabling Discoverable never touches the peer', async () => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: 401, central: 200 });

    const result = await bleEncounterApi.setDiscoverable({ enabled: true, age_claim_18: true });

    expect(socialCalls()).toEqual([`${CENTRAL}/encounter/discoverable`]);
    expect(centralInit().method).toBe('POST');
    expect(JSON.parse(centralInit().body)).toMatchObject({ enabled: true, age_claim_18: true });
    // Central gets the account credential, never the peer's device token.
    expect(centralInit().headers.Authorization).toBe('Bearer test-token');
    expect(result).toMatchObject({ success: true });
  });

  test('saving "share my interests" never touches the peer (peer lacks the endpoint)', async () => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: 404, central: 200 });

    await bleEncounterApi.setPersona({ interests_discoverable: true });

    expect(socialCalls()).toEqual([`${CENTRAL}/encounter/persona`]);
    expect(centralInit().method).toBe('PUT');
    expect(JSON.parse(centralInit().body)).toEqual({ interests_discoverable: true });
  });
});

describe('the account identity comes from central', () => {
  test('/auth/me never asks the peer, even one that would answer 200', async () => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: 200, central: 200 });

    await authApi.me();

    expect(socialCalls()).toEqual([`${CENTRAL}/auth/me`]);
    expect(centralInit().headers.Authorization).toBe('Bearer test-token');
  });
});

describe('reads fall back to central when the peer cannot serve them', () => {
  test.each([
    [401, 'does not know this user', () => bleEncounterApi.getDiscoverable(), '/encounter/discoverable'],
    [403, 'has not approved this phone', () => bleEncounterApi.getDiscoverable(), '/encounter/discoverable'],
    [404, 'has no such endpoint', () => bleEncounterApi.getPersona(), '/encounter/persona'],
  ])('peer %i (%s) -> replayed once on central', async (status, _why, call, path) => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: status, central: 200 });

    const result = await call();

    expect(socialCalls()).toEqual([`${LAN}/api/social${path}`, `${CENTRAL}${path}`]);
    expect(centralInit().headers.Authorization).toBe('Bearer test-token');
    expect(result).toMatchObject({ success: true });
  });

  test('a read the peer serves is not replayed', async () => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: 200, central: 200 });

    await bleEncounterApi.getDiscoverable();

    expect(socialCalls()).toEqual([`${LAN}/api/social/encounter/discoverable`]);
  });

  test('a peer server fault is not replayed', async () => {
    resolveTo(LAN);
    global.fetch = routeFetch({ lan: 500, central: 200 });

    await bleEncounterApi.getDiscoverable();

    expect(socialCalls()).toEqual([`${LAN}/api/social/encounter/discoverable`]);
  });

  test('a 401 from central itself is returned, not replayed in a loop', async () => {
    resolveTo(null); // resolver gives nothing -> central
    global.fetch = routeFetch({ lan: 200, central: 401 });

    await bleEncounterApi.getDiscoverable();

    expect(socialCalls()).toEqual([`${CENTRAL}/encounter/discoverable`]);
  });
});
