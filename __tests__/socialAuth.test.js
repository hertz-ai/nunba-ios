jest.mock('../js/shared/services/apiHelpers', () => ({getAccessToken: jest.fn(), getAccountEmail: jest.fn()}));
const URL = 'https://azurekong.hertzai.com/api/social/encounter/discoverable';
const response = (status, body = {}) => ({status, ok: status < 400, json: async () => body});
let api, helpers;
beforeEach(() => {
  jest.resetModules();
  helpers = require('../js/shared/services/apiHelpers');
  helpers.getAccessToken.mockResolvedValue('account-a');
  helpers.getAccountEmail.mockResolvedValue('test@example.invalid');
  api = require('../js/shared/services/socialAuth');
  global.fetch = jest.fn();
});
test('exchanges a rejected login and retries with the social token', async () => {
  fetch.mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200, {success: true, data: {token: 'social-a'}})).mockResolvedValueOnce(response(200));
  expect((await api.fetchSocialAuthenticated(URL, {method: 'GET', headers: {Authorization: 'Bearer stale'}})).status).toBe(200);
  expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer account-a');
  expect(fetch.mock.calls[1][0]).toBe('https://azurekong.hertzai.com/api/social/auth/link-hevolve');
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer social-a');
});
test('failed exchange preserves rejection and does not loop', async () => {
  fetch.mockResolvedValue(response(401));
  expect((await api.fetchSocialAuthenticated(URL, {headers: {}})).status).toBe(401);
  await api.fetchSocialAuthenticated(URL, {headers: {}});
  expect(fetch).toHaveBeenCalledTimes(3);
});
test('does not send the cloud exchange to a LAN node', async () => {
  fetch.mockResolvedValue(response(401));
  await api.fetchSocialAuthenticated('http://192.0.2.1:6777/api/social/test', {headers: {Authorization: 'Bearer device'}});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(helpers.getAccountEmail).not.toHaveBeenCalled();
});
test('account switch during exchange prevents retry with the previous account', async () => {
  fetch.mockResolvedValueOnce(response(401)).mockImplementationOnce(async () => {
    helpers.getAccessToken.mockResolvedValue('account-b');
    return response(200, {success: true, data: {token: 'social-a'}});
  });
  expect((await api.fetchSocialAuthenticated(URL, {headers: {}})).status).toBe(401);
  expect(fetch).toHaveBeenCalledTimes(2);
});
test('successful calls do not trigger an exchange', async () => {
  fetch.mockResolvedValue(response(200));
  await api.fetchSocialAuthenticated(URL, {headers: {}});
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(helpers.getAccountEmail).not.toHaveBeenCalled();
});
test('concurrent rejections share one exchange', async () => {
  fetch.mockImplementation(async (url, init) => {
    if (url.endsWith('link-hevolve')) return response(200, {success: true, data: {token: 'social-a'}});
    return response(init.headers.Authorization === 'Bearer social-a' ? 200 : 401);
  });
  const results = await Promise.all([api.fetchSocialAuthenticated(URL, {headers: {}}), api.fetchSocialAuthenticated(URL, {headers: {}})]);
  expect(results.map(r => r.status)).toEqual([200, 200]);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('link-hevolve'))).toHaveLength(1);
});
test('a 401 that lands after a concurrent exchange finished is replayed with its token', async () => {
  // Owner 10-24: "Session expired" while signed in.  Two reads leave with the
  // account token; A's 401 runs the exchange to completion, then B's 401
  // arrives.  exchange() is throttled for 30 s after any attempt, so B was
  // returned as a final 401 while a valid social token sat in the client.
  let releaseB;
  const lateB = new Promise((resolve) => { releaseB = resolve; });
  const B = 'https://azurekong.hertzai.com/api/social/resonance/wallet';
  fetch.mockImplementation(async (url, init) => {
    if (url.endsWith('link-hevolve')) return response(200, {success: true, data: {token: 'social-a'}});
    if (init.headers.Authorization === 'Bearer social-a') return response(200);
    return url === B ? lateB : response(401);
  });
  const a = api.fetchSocialAuthenticated(URL, {headers: {}});
  const b = api.fetchSocialAuthenticated(B, {headers: {}});
  expect((await a).status).toBe(200);
  releaseB(response(401));
  expect((await b).status).toBe(200);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('link-hevolve'))).toHaveLength(1);
});
test('/auth/me is an authenticated read: a rejected login is exchanged and retried', async () => {
  fetch.mockResolvedValueOnce(response(401)).mockResolvedValueOnce(response(200, {success: true, data: {token: 'social-a'}})).mockResolvedValueOnce(response(200));
  const me = 'https://azurekong.hertzai.com/api/social/auth/me';
  expect((await api.fetchSocialAuthenticated(me, {method: 'GET', headers: {}})).status).toBe(200);
  expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer social-a');
});
test('a 401 from a credential endpoint is never replayed', async () => {
  fetch.mockResolvedValue(response(401));
  for (const path of ['login', 'register', 'link-hevolve', 'mentor']) {
    await api.fetchSocialAuthenticated(`https://azurekong.hertzai.com/api/social/auth/${path}`, {method: 'POST', headers: {}});
  }
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(helpers.getAccountEmail).not.toHaveBeenCalled();
});
