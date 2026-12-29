import {getAccessToken, getAccountEmail} from './apiHelpers';

const CLOUD = 'https://azurekong.hertzai.com';
let session = null;

// Keep social credentials in memory and bound to the current login.
const currentSession = async () => {
  const accountToken = await getAccessToken();
  if (!session || session.accountToken !== accountToken) {
    session = {accountToken, token: null, validUntil: 0, retryAfter: 0, pending: null};
  }
  return session;
};

// The social token from the last exchange while it is within the life
// exchange() gave it; null once that has passed.
const freshToken = (state) => (Date.now() < state.validUntil ? state.token : null);

const exchange = async (state) => {
  if (state.pending) return state.pending;
  if (Date.now() < state.retryAfter) return null;
  state.pending = (async () => {
    const email = await getAccountEmail();
    if (!email || !state.accountToken) return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`${CLOUD}/api/social/auth/link-hevolve`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${state.accountToken}`},
        body: JSON.stringify({email}),
        signal: controller.signal,
      });
      const body = await response.json();
      if (!response.ok || body?.success !== true || typeof body?.data?.token !== 'string') return null;
      state.token = body.data.token;
      state.validUntil = Date.now() + 5 * 60 * 1000;
      return state.token;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  })();
  try {
    return await state.pending;
  } finally {
    state.pending = null;
    state.retryAfter = Date.now() + 30000;
  }
};

// A 401 from a credential endpoint (login, register, link-hevolve) means the
// credentials were wrong -- never replay it.  /auth/me is an ordinary
// authenticated read: without the exchange it always answered 401, so the
// app never learned its HARTOS user id.
const isCredentialEndpoint = (url) =>
  url.includes('/api/social/auth/') && !/\/api\/social\/auth\/me(?:[/?]|$)/.test(url);

export const fetchSocialAuthenticated = async (url, init) => {
  // Never exchange account credentials with a discovered node or custom host.
  if (!url.startsWith(`${CLOUD}/api/social/`)) return fetch(url, init);
  const state = await currentSession();
  const send = (token) => {
    const headers = {...init.headers};
    delete headers.Authorization;
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(url, {...init, headers});
  };
  const token = freshToken(state);
  const response = await send(token || state.accountToken);
  if (response.status !== 401 || !state.accountToken || isCredentialEndpoint(url)) return response;
  if (token) { state.token = null; state.validUntil = 0; }
  // A concurrent request's exchange may have stored a social token while this
  // one waited for its 401.  exchange() is throttled for 30 s after any
  // attempt, so that stored token is the only one that can replay this request.
  const socialToken = freshToken(state) || await exchange(state);
  // A logout/account switch during the exchange cannot replay the old request.
  if (!socialToken || await getAccessToken() !== state.accountToken) return response;
  return send(socialToken);
};
