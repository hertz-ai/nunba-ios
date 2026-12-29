/**
 * A switched-off feature is not a server fault.
 *
 * HARTOS answers 503 "<flag> feature flag is off" for a dark-launched
 * feature.  socialApi reported every non-OK response as an ApiError, and
 * ApiErrorBanner renders any 5xx as "Something's off on our end. Pull to
 * refresh."  Found on two phones: Start Chat (conversations flag off) raised
 * that banner on top of the screen's own "Couldn't start chat" alert, and
 * dropped the resolved peer as if it had failed.
 *
 * Style follows socialPeerFailover.test.js: real socialApi, mocked fetch,
 * assert on what was emitted.
 */

jest.mock('react-native', () => ({
  NativeModules: {
    OnboardingModule: {
      getUser_id: (cb) => cb('test-user-id'),
      getAccessToken: (cb) => cb('test-token'),
      getAccountEmail: (cb) => cb(null),
    },
  },
  DeviceEventEmitter: { emit: jest.fn() },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn().mockResolvedValue(null),
  setItem: jest.fn(),
}));

jest.mock('../js/shared/services/apiCache', () => {
  const wrap = (_key, _body, _ttl, fetcher) => fetcher();
  const bust = jest.fn();
  const bustAll = jest.fn();
  return { __esModule: true, default: { wrap, bust, bustAll }, wrap, bust, bustAll };
});

jest.mock('../js/shared/services/endpointResolver', () => ({
  __esModule: true,
  default: {
    getApiBaseUrl: jest.fn().mockResolvedValue(null),
    getApiBase: jest.fn().mockResolvedValue(null),
    getLastSource: jest.fn().mockReturnValue('cloud'),
    invalidateCache: jest.fn(),
  },
}));

const { DeviceEventEmitter } = require('react-native');
const endpointResolver = require('../js/shared/services/endpointResolver').default;
const { conversationsApi } = require('../js/shared/services/socialApi');

const answer = (status, body) => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
};
const apiErrors = () => DeviceEventEmitter.emit.mock.calls.filter(([name]) => name === 'ApiError');

afterEach(() => {
  jest.clearAllMocks();
  delete global.fetch;
});

test('a feature-flag-off 503 raises no banner and keeps the peer', async () => {
  answer(503, { success: false, error: 'conversations feature flag is off' });

  const result = await conversationsApi.create({ kind: 'dm', member_ids: ['u-b'] });

  // The caller still gets the server's reason to show in its own message.
  expect(result).toEqual({ success: false, error: 'conversations feature flag is off' });
  expect(apiErrors()).toHaveLength(0);
  expect(endpointResolver.invalidateCache).not.toHaveBeenCalled();
});

test('a feature-flag-off 503 on a read raises no banner either', async () => {
  answer(503, { success: false, error: 'conversations feature flag is off' });

  await conversationsApi.get('c1');

  expect(apiErrors()).toHaveLength(0);
});

test('any other 503 is still a server fault: banner and failover', async () => {
  answer(503, { success: false, error: 'database unavailable' });

  await conversationsApi.create({ kind: 'dm', member_ids: ['u-b'] });

  expect(apiErrors()).toEqual([['ApiError', { path: '/conversations', status: 503, method: 'POST' }]]);
  expect(endpointResolver.invalidateCache).toHaveBeenCalled();
});

test('a 503 with no JSON body is still a server fault', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: false, status: 503, json: () => Promise.reject(new Error('not json')),
  });

  await conversationsApi.get('c1');

  expect(apiErrors()).toHaveLength(1);
});
