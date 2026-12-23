/**
 * iOS chat to the person's own desktop must not stop at iOS's 60 s default.
 *
 * 2026-12-03, live: iPhone "hi" to teddy, desktop replied after 66 s, phone
 * had already shown "Could not reach the bot".  fetch sets no timeout, so
 * RCTNetworking leaves the request at the 60 s session default.  On iOS with
 * the LAN desktop resolved, chatApi's POST goes over XMLHttpRequest with a
 * 30 min timeout; everything else keeps fetch.
 */

let mockOS = 'ios';
let mockSource = 'lan';

jest.mock('react-native', () => ({
  NativeModules: {},
  Platform: {
    get OS() {
      return mockOS;
    },
  },
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
}));
jest.mock('../js/shared/services/apiHelpers', () => ({
  getAuthHeaders: jest.fn(() =>
    Promise.resolve({ 'Content-Type': 'application/json', Authorization: 'Bearer t' }),
  ),
  getUserId: jest.fn(),
}));
jest.mock('../js/shared/services/endpointResolver', () => ({
  __esModule: true,
  default: {
    getApiBase: jest.fn(() => Promise.resolve({ url: 'http://192.168.1.4:5000/', source: mockSource })),
    // Null, as after invalidateCache(): post must not read the source here.
    getLastSource: jest.fn(() => null),
  },
}));

const { chatApi, IOS_LAN_TURN_TIMEOUT_MS } = require('../js/shared/services/chatApi');

let xhrs;
class FakeXHR {
  constructor() {
    this.headers = {};
    xhrs.push(this);
  }
  open(method, url) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k, v) {
    this.headers[k] = v;
  }
  send(body) {
    this.body = body;
  }
}

beforeEach(() => {
  xhrs = [];
  global.XMLHttpRequest = FakeXHR;
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ via: 'fetch' }) }));
  mockOS = 'ios';
  mockSource = 'lan';
});

const flush = () => new Promise((r) => setImmediate(r));

test('iOS to the LAN desktop waits 30 minutes, not the 60 s default', async () => {
  const p = chatApi.customGpt({ text: 'hi' });
  await flush();
  expect(global.fetch).not.toHaveBeenCalled();
  expect(xhrs).toHaveLength(1);
  const x = xhrs[0];
  expect(IOS_LAN_TURN_TIMEOUT_MS).toBe(30 * 60 * 1000);
  expect(x.timeout).toBe(IOS_LAN_TURN_TIMEOUT_MS);
  expect(x.method).toBe('POST');
  expect(x.url).toBe('http://192.168.1.4:5000/chat/custom_gpt');
  expect(x.headers.Authorization).toBe('Bearer t');
  expect(JSON.parse(x.body)).toEqual({ text: 'hi' });
  x.responseText = JSON.stringify({ response: 'hello from teddy' });
  x.onload();
  await expect(p).resolves.toEqual({ response: 'hello from teddy' });
});

test('a timeout or network error still rejects, so the screen shows its error', async () => {
  const p1 = chatApi.customGpt({ text: 'hi' });
  await flush();
  xhrs[0].ontimeout();
  await expect(p1).rejects.toThrow();
  const p2 = chatApi.chat({ text: 'hi' });
  await flush();
  xhrs[1].onerror();
  await expect(p2).rejects.toThrow();
});

test('iOS to the cloud keeps fetch', async () => {
  mockSource = 'cloud';
  await expect(chatApi.customGpt({ text: 'hi' })).resolves.toEqual({ via: 'fetch' });
  expect(xhrs).toHaveLength(0);
});

test('Android keeps fetch (its native client sets its own per-path wait)', async () => {
  mockOS = 'android';
  await expect(chatApi.customGpt({ text: 'hi' })).resolves.toEqual({ via: 'fetch' });
  expect(xhrs).toHaveLength(0);
});

test('the source comes from the same resolver read as the URL (cache cleared in between)', async () => {
  const endpointResolver = require('../js/shared/services/endpointResolver').default;
  chatApi.customGpt({ text: 'hi' });
  await flush();
  expect(endpointResolver.getLastSource).not.toHaveBeenCalled();
  expect(xhrs).toHaveLength(1);
  expect(xhrs[0].timeout).toBe(IOS_LAN_TURN_TIMEOUT_MS);
});

test('no resolver answer: the legacy base, and fetch', async () => {
  const endpointResolver = require('../js/shared/services/endpointResolver').default;
  endpointResolver.getApiBase.mockRejectedValueOnce(new Error('not started'));
  await expect(chatApi.customGpt({ text: 'hi' })).resolves.toEqual({ via: 'fetch' });
  expect(global.fetch.mock.calls[0][0]).toBe('https://mailer.hertzai.com/chat/custom_gpt');
});
