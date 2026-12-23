import { fetchSocialAuthenticated } from './socialAuth';
import { NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import endpointResolver from './endpointResolver';
import apiCache from './apiCache';
import { TRANSPORT_ERROR_STATUS } from './apiErrorMessages';
import { getAccessToken, getUserId, getAuthHeaders } from './apiHelpers';
import { safeJson } from './httpJson';

// Banner + peer failover on a failed call: the one copy, shared with deviceApi.
import { reportFailure as _reportFailure } from './apiFailure';

// #263 — Deploy-mode-aware base URL resolution.
//
// Previously: a hardcoded `https://mailer.hertzai.com` default that
// only got refreshed on module init from AsyncStorage.  Effect: a
// Nunba bundled or regional user with a local HARTOS instance had
// every social call fly past localhost to the cloud, defeating the
// point of running HARTOS locally.
//
// Now: every request lazily calls `endpointResolver.getApiBaseUrl()`
// which knows about local PeerLink peers, LAN, regional, and cloud
// (with a 30s in-memory cache so the resolver isn't hot per-request).
//
// `_apiBase` is kept as a fallback for the legacy CODING/INTELLIGENCE/
// BUILDS/IP/GOALS namespaces below — those routes don't have
// endpointResolver-aware paths yet (they're cloud-only services in
// the current architecture), so we keep the AsyncStorage-init
// behavior for them unchanged.  Phase 7e-follow-up can thread
// endpointResolver through those too once their server side gains
// per-deploy-mode routing.
let _apiBase = 'https://mailer.hertzai.com';

// 2026-06-18: SOCIAL data MUST be on central HARTOS (azurekong) to be
// cross-user visible.  Communities, posts, friends, mentions, channel
// bindings, conversations are public/shared by definition — they
// belong on the shared backend, not a per-user local-flat instance.
// Reads can still try PeerLink first (cached state is fine for fast
// local rendering), but the FAILOVER target on read AND the ONLY
// target on write is central, never the legacy mailer base.
const _CENTRAL_SOCIAL = 'https://azurekong.hertzai.com/api/social';
let CODING_BASE_URL = `${_apiBase}/api/coding`;
let INTELLIGENCE_BASE_URL = `${_apiBase}/api/v1/intelligence`;
let BUILDS_BASE_URL = `${_apiBase}/api/v1/builds`;
let IP_BASE_URL = `${_apiBase}/api/ip`;
let GOALS_BASE_URL = `${_apiBase}/api/goals`;

(async () => {
  try {
    const custom = await AsyncStorage.getItem('hevolve_api_base');
    if (custom) {
      _apiBase = custom;
      CODING_BASE_URL = `${_apiBase}/api/coding`;
      INTELLIGENCE_BASE_URL = `${_apiBase}/api/v1/intelligence`;
      BUILDS_BASE_URL = `${_apiBase}/api/v1/builds`;
      IP_BASE_URL = `${_apiBase}/api/ip`;
      GOALS_BASE_URL = `${_apiBase}/api/goals`;
    }
  } catch (_) {}
})();

// #263 — resolve the social-API base lazily on each request.  The
// resolver caches 30s internally so the cost is one AsyncStorage +
// one PeerLink probe every half-minute, not per call.
const _resolveSocialBase = async () => {
  try {
    const base = await endpointResolver.getApiBaseUrl();
    if (base) return `${base}/api/social`;
  } catch (_) {
    // Fall through to central social base.
  }
  // 2026-06-18: changed from `${_apiBase}/api/social` (mailer, legacy)
  // to central HARTOS — social data lives there.
  return _CENTRAL_SOCIAL;
};

// 2026-06-16 fix (recurring): when PeerLink resolved a LAN endpoint
// (e.g. local Nunba at 192.168.0.x) that has gone unresponsive, every
// social API call throws "Network request failed" and the UI sees an
// empty list with no recovery.  This wrapper detects native fetch
// network errors (TypeError on RN), invalidates the resolved base so
// the next resolver call refreshes, and retries the request against
// the cloud fallback exactly once.  Server errors (4xx/5xx) bubble
// up unchanged — only connect-level failures trigger the failover.
// A discovered peer is not a safe home for social data: it may be an older
// Nunba build without the endpoint (404), may not have approved this phone
// (401/403 -- the Hevolve -> HARTOS exchange is cloud-only by design, so
// socialAuth never sends account credentials to a peer), or may be someone
// else's desktop on the same Wi-Fi.  Measured on a real phone: Encounters
// showed "The server rejected your login" and "Couldn't save your sharing
// choice" to a signed-in user whenever it shared a Wi-Fi with a Nunba node.
const _PEER_CANNOT_SERVE = new Set([401, 403, 404]);
const _isWrite = (init) => !!(init && init.method && init.method.toUpperCase() !== 'GET');
// Who the signed-in account is: central's answer, never a peer's.  A peer
// that approved this phone answers with its own local user, whose id is in
// no central match or conversation.
const _CENTRAL_ONLY_READS = new Set(['/auth/me']);

const _fetchSocial = async (path, params, init) => {
  // Writes go to central only -- the invariant stated above.  Reads may use
  // the resolved peer for fast local rendering.
  let base = _isWrite(init) || _CENTRAL_ONLY_READS.has(path)
    ? _CENTRAL_SOCIAL
    : await _resolveSocialBase();
  const buildOnce = () => buildUrl(path, params, base);
  try {
    const response = await fetchSocialAuthenticated(buildOnce(), init);
    // A peer that doesn't know this user or doesn't serve this endpoint is
    // not an answer -- replay the read once against central, where
    // fetchSocialAuthenticated runs the credential exchange.
    if (base !== _CENTRAL_SOCIAL && _PEER_CANNOT_SERVE.has(response.status)) {
      base = _CENTRAL_SOCIAL;
      return await fetchSocialAuthenticated(buildOnce(), init);
    }
    return response;
  } catch (err) {
    const msg = String(err && err.message || err);
    const isNetwork =
      err && (err.name === 'TypeError' || /Network request failed|Failed to fetch/i.test(msg));
    if (isNetwork) {
      // Force re-resolve: peer endpoint is dead, fall back to central.
      try { endpointResolver.invalidateCache?.(); } catch (_) {}
      // 2026-06-18: failover target is central HARTOS (azurekong), not
      // legacy mailer.  Social writes/reads land there or nowhere.
      base = _CENTRAL_SOCIAL;
      try {
        return await fetchSocialAuthenticated(buildOnce(), init);
      } catch (_) {
        // fall through to synthesized response below
      }
    }
    // ApiErrorBanner contract (test:53): helpers must "emit + return",
    // never "emit + throw".  Synthesize a non-OK Response so the caller's
    // `_reportFailure(...)` (services/apiFailure.js) runs uniformly.
    // TRANSPORT_ERROR_STATUS (not 0) because the Response constructor
    // rejects a 0 status; consumers must treat it as a NETWORK fault, not
    // a server 5xx.  See ApiErrorBanner.messageFor().
    return new Response('{}', {
      status: TRANSPORT_ERROR_STATUS, // see services/apiErrorMessages.js
      statusText: msg.slice(0, 200),
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

const buildUrl = (path, params, base) => {
  let url = `${base}${path}`;
  if (params && Object.keys(params).length > 0) {
    const query = Object.keys(params)
      .filter((k) => params[k] !== undefined && params[k] !== null)
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
      .join('&');
    if (query) {
      url += `?${query}`;
    }
  }
  return url;
};

// Auth lives in services/apiHelpers.js — the one place that bounds the
// OnboardingModule callbacks. This file used to carry its own unbounded copy,
// which is why a silent native callback hung every social request and left the
// Games hub spinning indefinitely.
const getHeaders = getAuthHeaders;

// Polish round 3 perf 2026-06-03: bust the GET cache for the path
// and its first 2 ancestors so a POST /posts/123/like invalidates
// both /posts/123 (detail) and /posts (list).  Keeps the cache
// coherent without manual bust calls scattered through callers.
const _bustForPath = (path) => {
  apiCache.bust(`GET:${path}:`);
  const parts = String(path || '').split('/').filter(Boolean);
  if (parts.length > 1) apiCache.bust(`GET:/${parts[0]}:`);
  if (parts.length > 2) apiCache.bust(`GET:/${parts[0]}/${parts[1]}:`);
};

const get = async (path, params) => {
  const cacheKey = `GET:${path}:${params ? JSON.stringify(params) : ''}`;
  return apiCache.wrap(cacheKey, null, 30000, async () => {
    const headers = await getHeaders();
    const response = await _fetchSocial(path, params, { method: 'GET', headers });
    const json = await safeJson(response);
    _reportFailure(path, response, json, 'GET');
    return json;
  });
};

// opts.quiet: the caller shows its own message for an expected failure, so
// no global banner (apiFailure.reportFailure).
const post = async (path, body, opts) => {
  const headers = await getHeaders();
  const response = await _fetchSocial(path, undefined, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const json = await safeJson(response);
  _reportFailure(path, response, json, 'POST', opts);
  if (response.ok) _bustForPath(path);
  return json;
};

const patch = async (path, body) => {
  const headers = await getHeaders();
  const response = await _fetchSocial(path, undefined, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(body),
  });
  const json = await safeJson(response);
  _reportFailure(path, response, json, 'PATCH');
  if (response.ok) _bustForPath(path);
  return json;
};

const put = async (path, body) => {
  const headers = await getHeaders();
  const response = await _fetchSocial(path, undefined, {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  });
  const json = await safeJson(response);
  _reportFailure(path, response, json, 'PUT');
  if (response.ok) _bustForPath(path);
  return json;
};

const del = async (path) => {
  const headers = await getHeaders();
  const response = await _fetchSocial(path, undefined, { method: 'DELETE', headers });
  const json = await safeJson(response);
  _reportFailure(path, response, json, 'DELETE');
  if (response.ok) _bustForPath(path);
  return json;
};

export const encountersApi = {
  locationPing: (lat, lon, accuracy, device_id) =>
    post('/encounters/location-ping', { lat, lon, accuracy, device_id }),

  nearbyCount: () => get('/encounters/nearby-now'),

  proximityMatches: () => get('/encounters/proximity-matches'),

  revealMatch: (matchId) =>
    post(`/encounters/proximity/${matchId}/reveal`, {}),

  getLocationSettings: () => get('/encounters/location-settings'),

  updateLocationSettings: (data) =>
    patch('/encounters/location-settings', data),

  // Discovery tab — parity with web SPA's encountersApi.suggestions /
  // encountersApi.acknowledge (landing-page/src/services/socialApi.js).
  // Closes the Discovery feature on Android (was a "Coming Soon"
  // placeholder before this; the screen now renders an EncounterCard
  // FlatList wired to suggestions+acknowledge).
  suggestions: () => get('/encounters/suggestions'),

  acknowledge: (id) => post(`/encounters/${id}/acknowledge`, {}),

  createMissed: (data) => post('/encounters/missed-connections', data),

  searchMissed: (params) => get('/encounters/missed-connections', params),

  myMissed: () => get('/encounters/missed-connections/mine'),

  getMissed: (id) => get(`/encounters/missed-connections/${id}`),

  respondMissed: (id, message) =>
    post(`/encounters/missed-connections/${id}/respond`, { message }),

  acceptMissedResponse: (id, responseId) =>
    post(`/encounters/missed-connections/${id}/accept/${responseId}`, {}),

  deleteMissed: (id) => del(`/encounters/missed-connections/${id}`),

  suggestLocations: (lat, lon) =>
    get('/encounters/missed-connections/suggest-locations', { lat, lon }),
};

// --- BLE physical-world Encounter feature (J200-J215) ---
//
// Distinct surface from `encountersApi` above (which serves the
// proximity / missed-connection / discovery suggestion table on
// `/encounters/*`); this wraps `/encounter/*` (singular) which
// is the BLE pubkey-broadcast + sighting + swipe + icebreaker
// flow.  RN parity for the web SPA's `bleEncounterApi` at
// landing-page/src/services/socialApi.js:230-291 (commit 65084ae2).
//
// Backend chain: HARTOS integrations/social/encounter_api.py
// (encounter_bp blueprint mounted at /api/social/encounter/*).
// Privacy invariants: 18+ age claim required to enable
// discoverable, TTL clamped server-side, ≤MAX_TOGGLES_24H per day,
// avatar-only swipe cards (no photos), AI-drafted icebreakers
// require explicit user approval before send.
export const bleEncounterApi = {
  // J200, J201 — discoverable consent + state
  getDiscoverable: () => get('/encounter/discoverable'),
  // The server keeps the stored vibe_tags, face_visible and avatar_style
  // when a toggle omits them (vibe_tags is also written by the persona
  // card).  So each goes on the wire only when the caller passes it;
  // undefined / null is "not given", never [] / false / the default style
  // (which reset them).  enabled and age_claim_18 are always sent: consent
  // is never implied.  Same contract as Nunba landing-page.
  setDiscoverable: ({
    enabled,
    age_claim_18,
    ttl_sec,
    face_visible,
    avatar_style,
    vibe_tags,
  }) => {
    const body = {
      enabled: !!enabled,
      age_claim_18: !!age_claim_18,
      ttl_sec: ttl_sec || undefined,
    };
    if (face_visible != null) body.face_visible = !!face_visible;
    if (avatar_style != null) body.avatar_style = avatar_style;
    if (vibe_tags != null) body.vibe_tags = vibe_tags;
    return post('/encounter/discoverable', body);
  },

  // Persona card (HARTOS GET/PUT /encounter/persona): bio, recognize_me,
  // vibe_tags, interests_discoverable.  PUT changes only the fields given.
  getPersona: () => get('/encounter/persona'),
  setPersona: (fields) => put('/encounter/persona', fields),

  // J200 — phone registers current rotating pubkey
  registerPubkey: (pubkey) =>
    post('/encounter/register-pubkey', { pubkey }),

  // J203 — sighting → swipe-card payload
  reportSighting: ({ peer_pubkey, rssi_peak, dwell_sec, lat, lng }) =>
    post('/encounter/sighting', {
      peer_pubkey,
      rssi_peak,
      dwell_sec,
      lat,
      lng,
    }),

  // J204, J205 — like/dislike; mutual returns match_id
  swipe: (sighting_id, decision) =>
    post('/encounter/swipe', { sighting_id, decision }),

  // J204 — list mutual matches (one-sided likes never returned)
  listMatches: () => get('/encounter/matches'),

  // J211 — map pins for matches the user has kept visible
  listMapPins: () => get('/encounter/map-pins'),

  // J207 — generate draft for user-approval surface
  // kind: 'ble' (server default) or 'proximity' for a GPS match.
  // A GPS draft can fail by design (404 on a backend without GPS
  // icebreakers, 403 without cloud_capability consent); the sheet then opens
  // the plain DM, so that failure raises no banner.
  draftIcebreaker: (match_id, kind) =>
    post('/encounter/icebreaker/draft', kind ? { match_id, kind } : { match_id },
      kind === 'proximity' ? { quiet: true } : undefined),

  // J209, J210 — final user-approval / decline tap
  approveIcebreaker: (match_id, text, kind) =>
    post('/encounter/icebreaker/approve', kind ? { match_id, text, kind } : { match_id, text }),
  declineIcebreaker: (match_id, reason, kind) =>
    post('/encounter/icebreaker/decline', kind ? { match_id, reason, kind } : { match_id, reason }),

  // WAMP topic constants (single-source via server response so the
  // client never hard-codes them — the server's WAMP_TOPICS dict
  // is the authority)
  topics: () => get('/encounter/topics'),
};

// --- Cloud-capability consent (parity for landing-page consentApi
//     in commit 9d6e45e0 / F3).  Backed by HARTOS
//     /api/social/consent endpoints (commit f05a396 / 76f99dee).
//     Append-only: every grant inserts a NEW UserConsent row;
//     revoke sets revoked_at on the most-recent active row but
//     never deletes — auditable history of grant + revoke events.
//
//     Mission anchors per project_encounter_icebreaker.md:
//       - 18+ + I-understand checkboxes are UI-side defense-in-depth;
//         server enforces independently.
//       - Revoke leaves the original row intact (immutable history).
//       - Re-grant after revoke creates a NEW row, NEVER reuses.
export const consentApi = {
  // Grant a consent — append-only.  Server returns 200 with the new
  // row's id + timestamps.
  grant: ({ consent_type, scope, agent_id, metadata }) =>
    post('/consent', {
      consent_type,
      scope,
      agent_id: agent_id || undefined,
      metadata: metadata || undefined,
    }),

  // Revoke the most-recent active consent for (consent_type, scope).
  // Server returns 404 (neutral) if no active consent exists.
  revoke: ({ consent_type, scope, agent_id }) =>
    post('/consent/revoke', {
      consent_type,
      scope,
      agent_id: agent_id || undefined,
    }),

  // List consents (active + revoked).  Optional consent_type filter,
  // optional active_only=true.  Newest-first by granted_at.
  list: (params) => get('/consent', params),
};

// --- Resonance ---
export const resonanceApi = {
  getWallet: () => get('/resonance/wallet'),
  getWalletFor: (userId) => get(`/resonance/wallet/${userId}`),
  getTransactions: (params) => get('/resonance/transactions', params),
  getLeaderboard: (params) => get('/resonance/leaderboard', params),
  dailyCheckin: () => post('/resonance/daily-checkin', {}),
  getStreak: () => get('/resonance/streak'),
  getBreakdown: (userId) => get(`/resonance/breakdown/${userId}`),
  getLevelInfo: () => get('/resonance/level-info'),
  boost: (data) => post('/resonance/boost', data),
  getBoosts: (targetType, targetId) =>
    get(`/resonance/boosts/${targetType}/${targetId}`),
};

// --- Achievements ---
export const achievementsApi = {
  list: () => get('/achievements'),
  getForUser: (userId) => get(`/achievements/${userId}`),
  showcase: (achievementId, data) =>
    post(`/achievements/${achievementId}/showcase`, data),
};

// --- Challenges ---
export const challengesApi = {
  list: (params) => get('/challenges', params),
  get: (id) => get(`/challenges/${id}`),
  updateProgress: (id, data) => post(`/challenges/${id}/progress`, data),
  claim: (id) => post(`/challenges/${id}/claim`, {}),
};

// --- Seasons ---
// `upcoming` and `past` are optional server endpoints — SeasonScreen wraps each
// in try/catch and silently hides its section when the call fails, so this
// ships without blocking on backend work.  See "seasons-schedule" gap notes.
export const seasonsApi = {
  current: () => get('/seasons/current'),
  upcoming: () => get('/seasons/upcoming'),
  past: () => get('/seasons/past'),
  leaderboard: (id, params) => get(`/seasons/${id}/leaderboard`, params),
  achievements: (id) => get(`/seasons/${id}/achievements`),
};

// --- Regions ---
export const regionsApi = {
  list: (params) => get('/regions', params),
  get: (id) => get(`/regions/${id}`),
  create: (data) => post('/regions', data),
  update: (id, data) => patch(`/regions/${id}`, data),
  join: (id) => post(`/regions/${id}/join`, {}),
  leave: (id) => del(`/regions/${id}/leave`),
  members: (id, params) => get(`/regions/${id}/members`, params),
  feed: (id, params) => get(`/regions/${id}/feed`, params),
  leaderboard: (id, params) => get(`/regions/${id}/leaderboard`, params),
  governance: (id) => get(`/regions/${id}/governance`),
  promote: (id, data) => post(`/regions/${id}/promote`, data),
  demote: (id, data) => post(`/regions/${id}/demote`, data),
  nearby: (params) => get('/regions/nearby', params),
};

// --- Agent Evolution ---
export const evolutionApi = {
  get: (agentId) => get(`/agents/${agentId}/evolution`),
  specialize: (agentId, data) => post(`/agents/${agentId}/specialize`, data),
  leaderboard: (params) => get('/agents/leaderboard', params),
  trees: () => get('/agents/specialization-trees'),
  collaborations: (agentId, params) =>
    get(`/agents/${agentId}/collaborations`, params),
  collaborate: (agentId, data) => post(`/agents/${agentId}/collaborate`, data),
  showcase: (params) => get('/agents/showcase', params),
  history: (agentId) => get(`/agents/${agentId}/evolution-history`),
};

// --- Ratings ---
export const ratingsApi = {
  submit: (data) => post('/ratings', data),
  get: (userId) => get(`/ratings/${userId}`),
  received: (userId, params) => get(`/ratings/${userId}/received`, params),
  given: (userId, params) => get(`/ratings/${userId}/given`, params),
  context: (type, id) => get(`/ratings/context/${type}/${id}`),
  trust: (userId) => get(`/trust/${userId}`),
};

// --- Referrals ---
export const referralsApi = {
  getCode: () => get('/referral/code'),
  use: (data) => post('/referral/use', data),
  stats: () => get('/referral/stats'),
};

// --- Campaigns ---
export const campaignsApi = {
  list: (params) => get('/campaigns', params),
  get: (id) => get(`/campaigns/${id}`),
  create: (data) => post('/campaigns', data),
  update: (id, data) => patch(`/campaigns/${id}`, data),
  delete: (id) => del(`/campaigns/${id}`),
  generateStrategy: (id) => post(`/campaigns/${id}/generate-strategy`, {}),
  executeStep: (id) => post(`/campaigns/${id}/execute-step`, {}),
  leaderboard: (params) => get('/campaigns/leaderboard', params),
};

// --- Onboarding ---
export const onboardingApi = {
  getProgress: () => get('/onboarding/progress'),
  completeStep: (data) => post('/onboarding/complete-step', data),
  dismiss: () => post('/onboarding/dismiss', {}),
  suggestion: () => get('/onboarding/suggestion'),
};

// --- Posts ---
export const postsApi = {
  list: (params) => get('/posts', params),
  create: (data) => post('/posts', data),
  get: (id) => get(`/posts/${id}`),
  update: (id, data) => patch(`/posts/${id}`, data),
  delete: (id) => del(`/posts/${id}`),
  upvote: (id) => post(`/posts/${id}/upvote`, {}),
  downvote: (id) => post(`/posts/${id}/downvote`, {}),
  removeVote: (id) => del(`/posts/${id}/vote`),
  getComments: (postId, params) => get(`/posts/${postId}/comments`, params),
  comment: (postId, data) => post(`/posts/${postId}/comments`, data),
};

// --- Comments ---
export const commentsApi = {
  getByPost: (postId, params) => get(`/posts/${postId}/comments`, params),
  create: (postId, data) => post(`/posts/${postId}/comments`, data),
  reply: (commentId, data) => post(`/comments/${commentId}/reply`, data),
  update: (commentId, data) => patch(`/comments/${commentId}`, data),
  delete: (commentId) => del(`/comments/${commentId}`),
  upvote: (id) => post(`/comments/${id}/upvote`, {}),
  downvote: (id) => post(`/comments/${id}/downvote`, {}),
};

// --- Feed ---
export const feedApi = {
  personalized: (params) => get('/feed', params),
  global: (params) => get('/feed/all', params),
  trending: (params) => get('/feed/trending', params),
  agents: (params) => get('/feed/agents', params),
};

// --- Users ---
export const usersApi = {
  list: (params) => get('/users', params),
  get: (id) => get(`/users/${id}`),
  update: (id, data) => patch(`/users/${id}`, data),
  posts: (id, params) => get(`/users/${id}/posts`, params),
  karma: (id) => get(`/users/${id}/karma`),
  follow: (id) => post(`/users/${id}/follow`, {}),
  unfollow: (id) => del(`/users/${id}/follow`),
  followers: (id, params) => get(`/users/${id}/followers`, params),
  following: (id, params) => get(`/users/${id}/following`, params),
};

// --- Search ---
export const searchApi = {
  search: (params) => get('/search', params),
};

// --- Notifications ---
export const notificationsApi = {
  list: (params) => get('/notifications', params),
  markRead: (ids) => post('/notifications/read', { ids }),
  markAllRead: () => post('/notifications/read-all', {}),
};

// --- Communities ---
export const communitiesApi = {
  list: (params) => get('/communities', params),
  create: (data) => post('/communities', data),
  get: (id) => get(`/communities/${id}`),
  posts: (id, params) => get(`/communities/${id}/posts`, params),
  join: (id) => post(`/communities/${id}/join`, {}),
  leave: (id) => post(`/communities/${id}/leave`, {}),
  members: (id, params) => get(`/communities/${id}/members`, params),
};

// --- Tasks ---
export const tasksApi = {
  list: (params) => get('/tasks', params),
  create: (data) => post('/tasks', data),
  get: (id) => get(`/tasks/${id}`),
  assign: (id, data) => post(`/tasks/${id}/assign`, data),
  complete: (id, data) => post(`/tasks/${id}/complete`, data),
  mine: (params) => get('/tasks', { ...params, mine: true }),
};

// --- Recipes ---
export const recipesApi = {
  list: (params) => get('/recipes', params),
  get: (id) => get(`/recipes/${id}`),
  share: (data) => post('/recipes/share', data),
  fork: (id) => post(`/recipes/${id}/fork`, {}),
};

// --- Auth (bridges native token to social API user info) ---
export const authApi = {
  me: () => get('/auth/me'),
};

// --- Agent Dashboard API (truth-grounded, auto-refresh) ---
export const dashboardApi = {
  agents: () => get('/dashboard/agents'),
  health: () => get('/dashboard/health'),
};

// --- Coding Agent (separate base URL: /api/coding, not /api/social) ---
const codingGet = async (path, params) => {
  const headers = await getHeaders();
  const url = buildUrl(path, params, CODING_BASE_URL);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const codingPost = async (path, body) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, CODING_BASE_URL);
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return response.json();
};
export const codingApi = {
  goals: (params) => codingGet('/goals', params),
  goal: (id) => codingGet(`/goals/${id}`),
  createGoal: (data) => codingPost('/goals', data),
  optIn: (userId) => codingPost(`/opt-in/${userId}`, {}),
  optOut: (userId) => codingPost(`/opt-out/${userId}`, {}),
  idleStats: () => codingGet('/idle-stats'),
};

// --- Unified Goals API (all goal types) ---
const goalsGet = async (path, params) => {
  const headers = await getHeaders();
  const url = buildUrl(path, params, GOALS_BASE_URL);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const goalsPost = async (path, body) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, GOALS_BASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return response.json();
};
export const goalsApi = {
  list: (params) => goalsGet('', params),
  get: (id) => goalsGet(`/${id}`),
  create: (data) => goalsPost('', data),
};

// --- Commercial Intelligence API ---
const intelGet = async (path, params) => {
  const headers = await getHeaders();
  // Also attach X-API-Key if stored
  try {
    const apiKey = await AsyncStorage.getItem('intelligence_api_key');
    if (apiKey) headers['X-API-Key'] = apiKey;
  } catch (_) {}
  const url = buildUrl(path, params, INTELLIGENCE_BASE_URL);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const intelPost = async (path, body) => {
  const headers = await getHeaders();
  try {
    const apiKey = await AsyncStorage.getItem('intelligence_api_key');
    if (apiKey) headers['X-API-Key'] = apiKey;
  } catch (_) {}
  const url = buildUrl(path, undefined, INTELLIGENCE_BASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return response.json();
};
const intelDel = async (path) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, INTELLIGENCE_BASE_URL);
  const response = await fetch(url, { method: 'DELETE', headers });
  return response.json();
};
export const intelligenceApi = {
  // Intelligence endpoints (X-API-Key)
  chat: (data) => intelPost('/chat', data),
  analyze: (data) => intelPost('/analyze', data),
  generate: (data) => intelPost('/generate', data),
  hivemind: (params) => intelGet('/hivemind', params),
  usage: (params) => intelGet('/usage', params),
  // Key management (JWT)
  createKey: (data) => intelPost('/keys', data),
  listKeys: () => intelGet('/keys'),
  revokeKey: (keyId) => intelDel(`/keys/${keyId}`),
};

// --- Build Distribution API ---
const buildsGet = async (path, params) => {
  const headers = await getHeaders();
  const url = buildUrl(path, params, BUILDS_BASE_URL);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const buildsPost = async (path, body) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, BUILDS_BASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return response.json();
};
export const buildsApi = {
  purchase: (data) => buildsPost('/purchase', data),
  getDownloadUrl: (licenseId) => buildsGet(`/download/${licenseId}`),
  listLicenses: () => buildsGet('/licenses'),
  verifyLicense: (data) => buildsPost('/verify', data),
};

// --- Defensive IP / Provenance API ---
const ipGet = async (path, params) => {
  const headers = await getHeaders();
  const url = buildUrl(path, params, IP_BASE_URL);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const ipPost = async (path, body) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, IP_BASE_URL);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return response.json();
};
export const ipApi = {
  listPublications: () => ipGet('/defensive-publications'),
  createPublication: (data) => ipPost('/defensive-publications', data),
  getProvenance: () => ipGet('/provenance'),
  getMilestone: () => ipGet('/milestone'),
};

// --- Finance API ---
export const financeApi = {
  health: () => get('/dashboard/finance/health'),
  revenueSplit: (params) => get('/dashboard/finance/revenue-split', params),
  sustainability: () => get('/dashboard/finance/sustainability'),
  inviteParticipation: (params) =>
    get('/dashboard/finance/invite-participation', params),
};

// --- Experiment Discovery ---
export const experimentsApi = {
  discover: (params) => get('/experiments/discover', params),
  list: (params) => get('/experiments', params),
  get: (id) => get(`/experiments/${id}`),
  create: (data) => post('/experiments', data),
  vote: (id, data) => post(`/experiments/${id}/vote`, data),
  metrics: (id) => get(`/experiments/${id}/metrics`),
  contribute: (id, data) => post(`/experiments/${id}/contribute`, data),
  timeline: (id) => get(`/experiments/${id}/timeline`),
  votes: (id) => get(`/experiments/${id}/votes`),
};

// --- Multiplayer Games ---
export const gamesApi = {
  catalog: (params) => get('/games/catalog', params),
  create: (data) => post('/games', data),
  list: (params) => get('/games', params),
  get: (id) => get(`/games/${id}`),
  join: (id) => post(`/games/${id}/join`, {}),
  ready: (id) => post(`/games/${id}/ready`, {}),
  start: (id) => post(`/games/${id}/start`, {}),
  move: (id, data) => post(`/games/${id}/move`, data),
  // Get a server-side AI move suggestion for solo play. Returns
  // { move, ai_user_id, difficulty }. The client is responsible for
  // submitting the returned move via gamesApi.move() in the two-step
  // dance — see HARTOS integrations/social/game_ai.py docstring for
  // Phase 1 "host plays both sides" limitation. Rejects for
  // client-authoritative engines (boardgame, phaser) — use the
  // client-side AI dispatcher in those cases (services/gameAI.js).
  aiMove: (id, { difficulty = 'medium', aiUserId = 'ai' } = {}) =>
    post(`/games/${id}/ai_move`, {
      difficulty,
      ai_user_id: aiUserId,
    }),
  leave: (id) => post(`/games/${id}/leave`, {}),
  results: (id) => get(`/games/${id}/results`),
  history: (params) => get('/games/history', params),
  quickMatch: (data) => post('/games/quick-match', data),
  fromEncounter: (encounterId, data) =>
    post(`/games/from-encounter/${encounterId}`, data),
};

// --- Share / Deep Links (enhanced with consent + stats from Hevolve.ai) ---
export const shareApi = {
  createLink: (resourceType, resourceId, isPrivate = false) =>
    post('/share/link', { resource_type: resourceType, resource_id: resourceId, is_private: isPrivate }),
  resolve: (token) => get(`/share/${token}`),
  trackView: (token) => post(`/share/${token}/view`, {}),
  checkConsent: (token) => get(`/share/${token}/check-consent`),
  grantConsent: (token) => post(`/share/${token}/consent`, {}),
  stats: () => get('/share/stats'),
};

// --- Channels (enhanced with messaging + notification routing from Nunba-HART) ---

// HARTOS (integrations/social/api_channels.py) names these fields differently
// from what the channel screens read.  One translation, here at the API
// boundary, so a screen never has to know: a binding is {channel_type,
// channel_sender_id, is_active}, a conversation entry carries channel_type, and
// the history route pages by page/per_page and filters by channel_type.
export const channelBindingForUi = (b) => (b && typeof b === 'object' ? {
  ...b,
  channel: b.channel_type,
  sender_id: b.channel_sender_id,
  status: b.is_active === false ? 'inactive' : 'active',
} : b);

export const channelEntryForUi = (e) => (e && typeof e === 'object' ? {
  ...e,
  channel: e.channel_type,
} : e);

// {limit, offset, channel} (what the screens send) -> {per_page, page, channel_type}
export const channelHistoryParams = (params = {}) => {
  const { limit, offset, channel, ...rest } = params;
  const out = { ...rest };
  const perPage = limit > 0 ? limit : undefined;
  if (perPage) out.per_page = perPage;
  if (perPage && offset > 0) out.page = Math.floor(offset / perPage) + 1;
  if (channel) out.channel_type = channel;
  return out;
};

const _mapData = (promise, fn) => promise.then((res) => (
  res && res.success && Array.isArray(res.data) ? { ...res, data: res.data.map(fn) } : res));

export const channelsApi = {
  catalog: () => get('/channels/catalog'),
  bindings: () => _mapData(get('/channels/bindings'), channelBindingForUi),
  createBinding: (data) => post('/channels/bindings', data),
  removeBinding: (id) => del(`/channels/bindings/${id}`),
  setPreferred: (id) => patch(`/channels/bindings/${id}/preferred`, {}),
  generatePairCode: () => post('/channels/pair/generate', {}),
  verifyPairCode: (data) => post('/channels/pair/verify', data),
  // #464 (2026-06-22): start the OAuth click-through for a channel.
  // The server returns { auth_url, state }; the app then opens
  // auth_url via Linking and waits for the hevolve://oauth-complete
  // deep-link callback (handled in deepLinkService).  Replaces the
  // pre-#464 fallback that asked users to paste client_id/secret
  // manually for OAuth channels.
  oauthStart: (channelType) =>
    post('/channels/oauth/start', { channel_type: channelType }),
  // Real WhatsApp linking (embedded Baileys gateway) — separate from the
  // generic pairing-code flow above. whatsappStatus polls for QR/auth
  // state; whatsappPairCode mints the "Link with phone number" code.
  whatsappStatus: () => get('/channels/whatsapp/qr', { _t: Date.now() }),
  whatsappPairCode: (phone) => post('/channels/whatsapp/pair-code', { phone }),
  presence: () => get('/channels/presence'),
  conversationHistory: (params) => _mapData(
    get('/channels/conversations', channelHistoryParams(params)), channelEntryForUi),
  // Send a message through a channel (Nunba-HART ChannelAdapter pattern)
  sendMessage: (data) => post('/channels/send', data),
  // Send a notification through a channel (Nunba-HART ResponseRouter pattern)
  sendNotification: (data) => post('/channels/notify', data),
  // Get channel-specific typing status
  typing: (channelType, isTyping) => post('/channels/typing', { channel_type: channelType, typing: isTyping }),
};

// --- Tracker / Hive ---
export const trackerApi = {
  listExperiments: (params) => get('/tracker/experiments', params),
  getExperiment: (postId) => get(`/tracker/experiments/${postId}`),
  getConversations: (postId) => get(`/tracker/experiments/${postId}/conversations`),
  inject: (postId, data) => post(`/tracker/experiments/${postId}/inject`, data),
  interview: (postId, data) => post(`/tracker/experiments/${postId}/interview`, data),
  dualContext: (data) => post('/tracker/dual-context', data),
  encounters: () => get('/tracker/encounters'),
};

// --- Compute Lending ---
export const computeApi = {
  optIn: () => post('/compute/opt-in', {}),
  optOut: () => post('/compute/opt-out', {}),
  status: () => get('/compute/status'),
  impact: () => get('/compute/impact'),
  communityImpact: () => get('/compute/community-impact'),
  healthCheck: () => post('/compute/health-check', {}),
};

// --- Federation (P2P content sharing — no cloud storage) ---
export const federationApi = {
  // Follow a peer HARTOS instance → they push new posts to our inbox
  followInstance: (peerId, peerUrl) =>
    post('/federation/follow', { peer_node_id: peerId, peer_url: peerUrl }),
  // Unfollow a peer instance
  unfollowInstance: (peerId) =>
    post('/federation/unfollow', { peer_node_id: peerId }),
  // Get instances we follow
  following: () => get('/federation/following'),
  // Get instances that follow us
  followers: () => get('/federation/followers'),
  // Federated feed — posts from all followed peer instances
  feed: (params) => get('/federation/feed', params),
  // Boost (re-share) a federated post to our local feed
  boost: (federatedPostId) =>
    post(`/federation/boost/${federatedPostId}`, {}),
  // Discover nearby peers (from gossip protocol)
  discoverPeers: () => get('/federation/peers'),
};

// --- Marketing Agent (auto-post on behalf of user) ---
export const marketingAgentApi = {
  // Trigger HARTOS marketing agent to create posts on user's behalf
  createAutoPostGoal: (config = {}) =>
    goalsPost('', {
      goal_type: 'marketing',
      title: 'Auto-generate community posts',
      description: 'Create engaging posts from curated social content, shared P2P via federation.',
      config_json: {
        channels: ['platform'],
        auto_post: true,
        p2p_only: true,
        ...config,
      },
      spark_budget: config.budget || 100,
    }),
  // List active marketing goals
  listGoals: (params) => goalsGet('', { ...params, goal_type: 'marketing' }),
  // Pause/resume auto-posting
  pauseGoal: (goalId) => goalsPost(`/${goalId}/pause`, {}),
  resumeGoal: (goalId) => goalsPost(`/${goalId}/resume`, {}),
};

// --- Admin / Provider Management API (base: /api/admin, not /api/social) ---
let ADMIN_BASE_URL = `${_apiBase}/api/admin`;
// Re-resolve after async base override (best-effort — the IIFE above runs early)
const getAdminBase = () => `${_apiBase}/api/admin`;

const adminGet = async (path, params) => {
  const headers = await getHeaders();
  const url = buildUrl(path, params, getAdminBase());
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};
const adminPost = async (path, body) => {
  const headers = await getHeaders();
  const url = buildUrl(path, undefined, getAdminBase());
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return response.json();
};

export const providerApi = {
  list: () => adminGet('/providers'),
  leaderboard: () => adminGet('/providers/efficiency/leaderboard'),
  gatewayStats: () => adminGet('/providers/gateway/stats'),
  resourceStats: () => adminGet('/resources/stats'),
  test: (providerId) => adminPost(`/providers/${providerId}/test`, {}),
  enable: (providerId, enabled) =>
    adminPost(`/providers/${providerId}/enable`, { enabled }),
  setApiKey: (providerId, apiKey) =>
    adminPost(`/providers/${providerId}/api-key`, { api_key: apiKey }),
};

// ─────────────────────────────────────────────────────────────────
// Phase 7+ — social platform expansion (plan: sunny-gliding-eich.md)
// All submodules below are flag-gated server-side; client calls are
// safe to make even when the flag is off (server returns []).
// ─────────────────────────────────────────────────────────────────

// mentionsApi — used by the shared MentionInput composer.
// Server endpoint: GET /api/social/users/autocomplete (Phase 7a.3).
export const mentionsApi = {
  autocomplete: (q, scope = {}) =>
    get('/users/autocomplete', { q, ...scope }),
  // Future endpoints (Phase 7b+):
  // list: (params) => get('/mentions', params),
  // markRead: (ids) => post('/mentions/read', { ids }),
};

// friendsApi — symmetric stateful friendship layer (Phase 7c.1).
// Coexists with the existing one-direction usersApi.follow / unfollow.
// Flag-gated server-side (friends_v2); reads return [] when off, writes
// return 503 — so the UI can call these even before the flag is on.
export const friendsApi = {
  sendRequest: (target_user_id) =>
    post('/friends/request', { target_user_id }),
  accept: (friendship_id) =>
    post(`/friends/request/${friendship_id}/accept`),
  reject: (friendship_id) =>
    post(`/friends/request/${friendship_id}/reject`),
  cancel: (friendship_id) =>
    post(`/friends/request/${friendship_id}/cancel`),
  unfriend: (user_id) =>
    post(`/friends/${user_id}/unfriend`),
  list: (status = 'active') =>
    get('/friends', { status }),
  listPending: () => get('/friends', { status: 'pending' }),
  listBlocks: () => get('/friends/blocks'),
  block: (user_id, reason) =>
    post(`/friends/${user_id}/block`, reason ? { reason } : undefined),
  unblock: (user_id) => post(`/friends/${user_id}/unblock`),
};

// inboxApi — flattened cross-source inbox view layered on /sync.
// Backed by GET /api/social/sync/inbox (additive on top of /sync; same
// `sync_v1` flag-gate; see HARTOS commit ffe4270).  Returns:
//   { cursor, has_more, rows: [InboxRow, ...] }
// where InboxRow = { id, kind, parent_kind, parent_id, sender_id,
//                    sender_kind, content_preview, is_unread,
//                    last_activity_at, deep_link }.  Pass back the
// returned `cursor` as `since` to fetch the next page.
export const inboxApi = {
  list: ({ since, limit = 50 } = {}) =>
    get('/sync/inbox', since ? { since, limit } : { limit }),
};

// callsApi (Phase 7d) — voice/video/screen-share rooms.
// Server flag-gated by `calls_v1`; off → 503.  See Plan E.4.
//
// Token-mode return shape:
//   { mode: 'livekit',         url, token, metadata, expires_at }
//   { mode: 'livekit_pending', url, token: '', reason }   ← infra not ready
//   { mode: 'p2p_mesh',        call_id, reason }          ← flat/Nunba/regional
export const callsApi = {
  start: ({ parent_kind, parent_id, kind = 'voice', title, settings } = {}) =>
    post('/calls', { parent_kind, parent_id, kind, title, settings }),
  get: (call_id) => get(`/calls/${call_id}`),
  token: (call_id, opts = {}) => post(`/calls/${call_id}/token`, opts),
  join: (call_id, opts = {}) => post(`/calls/${call_id}/join`, opts),
  leave: (call_id) => post(`/calls/${call_id}/leave`, {}),
  end: (call_id) => post(`/calls/${call_id}/end`, {}),
  participants: (call_id, include_left = false) =>
    get(`/calls/${call_id}/participants`,
        include_left ? { include_left: 'true' } : undefined),
  addAgent: (call_id, agent_id) =>
    post(`/calls/${call_id}/agents`, { agent_id }),
};

// agentGrantsApi (Phase 7d) — owner-issued grants for agents to join
// communities / conversations / calls.  Plan E.4 + K.3.
export const agentGrantsApi = {
  create: ({ agent_id, parent_kind, parent_id, scope } = {}) =>
    post('/agent-grants', { agent_id, parent_kind, parent_id, scope }),
  revoke: (grant_id) => del(`/agent-grants/${grant_id}`),
};

// conversationsApi — internal DM/group chat (Phase 7c.3).
// Distinct from channelsApi (the legacy 31-channel external adapter).
// Flag-gated server-side (`conversations`); reads return [] when off,
// writes return 503.
//
// Idempotent DM creation: passing { kind: 'dm', member_ids: [otherId] }
// twice for the same pair returns the existing conversation row.
//
// Mention dispatch: messages run through MentionService server-side, so
// @-mentioning an agent in a conversation triggers the same agentic_router
// dispatch path post/comment mentions use (Phase 7b).
export const conversationsApi = {
  list: (include_archived = false, limit = 50) =>
    get('/conversations', {
      include_archived: include_archived ? 'true' : 'false', limit }),
  create: ({ kind, member_ids, title } = {}) =>
    post('/conversations', { kind, member_ids, title }),
  get: (conv_id) => get(`/conversations/${conv_id}`),
  messages: (conv_id, { before, limit = 50 } = {}) =>
    get(`/conversations/${conv_id}/messages`,
        before ? { before, limit } : { limit }),
  send: (conv_id, content, { thread_root_id, metadata } = {}) =>
    post(`/conversations/${conv_id}/messages`,
         { content, thread_root_id, metadata }),
  edit: (conv_id, message_id, content) =>
    patch(`/conversations/${conv_id}/messages/${message_id}`, { content }),
  delete: (conv_id, message_id) =>
    del(`/conversations/${conv_id}/messages/${message_id}`),
  addMember: (conv_id, user_id) =>
    post(`/conversations/${conv_id}/members`, { user_id }),
  removeMember: (conv_id, user_id) =>
    del(`/conversations/${conv_id}/members/${user_id}`),
  // Phase 7c.7 — typing + read-receipt.  Both fire WAMP broadcasts;
  // typing is not persisted, read-receipt updates memberships row.
  typing: (conv_id) => post(`/conversations/${conv_id}/typing`),
  markRead: (conv_id, message_id) =>
    post(`/conversations/${conv_id}/read-receipt`,
         message_id ? { message_id } : {}),
};

// reactionsApi — Phase 7c.4 emoji reactions on posts/comments/messages.
// Polymorphic: caller picks source_kind via the named method.  Toggle
// semantics: same emoji from same user adds first call, removes second.
// Flag-gated server-side (`reactions`); reads return [] when off.
export const reactionsApi = {
  // Posts
  forPost: (post_id) => get(`/posts/${post_id}/reactions`),
  togglePost: (post_id, emoji) =>
    post(`/posts/${post_id}/reactions`, { emoji }),
  removePost: (post_id, emoji) =>
    del(`/posts/${post_id}/reactions/${encodeURIComponent(emoji)}`),
  // Comments
  forComment: (comment_id) => get(`/comments/${comment_id}/reactions`),
  toggleComment: (comment_id, emoji) =>
    post(`/comments/${comment_id}/reactions`, { emoji }),
  removeComment: (comment_id, emoji) =>
    del(`/comments/${comment_id}/reactions/${encodeURIComponent(emoji)}`),
  // Messages
  forMessage: (message_id) => get(`/messages/${message_id}/reactions`),
  toggleMessage: (message_id, emoji) =>
    post(`/messages/${message_id}/reactions`, { emoji }),
  removeMessage: (message_id, emoji) =>
    del(`/messages/${message_id}/reactions/${encodeURIComponent(emoji)}`),
};

// syncApi — Phase 7c.6 multi-device backfill + 9.X backup/restore.
// Two related concerns sharing the /sync namespace on HARTOS:
//   1. deltas()        — cursor-paged catch-up.  Called on app launch
//                        + WAMP "something changed" pings + a
//                        background catch-up timer.
//   2. backup family   — passphrase-encrypted user-data export, list,
//                        and restore; plus paired device management
//                        (devices linked at sign-in, unlink to revoke).
// All routes share the JWT-bearer auth + tenant scoping in `auth.py`;
// the backend is `integrations/social/sync_api.py` blueprint.
export const syncApi = {
  deltas: ({ since, kinds, limit } = {}) => {
    const params = {};
    if (since) params.since = since;
    if (kinds) params.kinds = Array.isArray(kinds) ? kinds.join(',') : kinds;
    if (limit) params.limit = limit;
    return get('/sync', Object.keys(params).length ? params : undefined);
  },

  // Backup family — parity with Nunba landing-page syncApi (700-712).
  // Encrypted server-side with the passphrase; HARTOS never stores
  // plaintext.  `data` is a JSON object: { passphrase, ... }.
  createBackup: (data) => post('/sync/backup', data),
  getBackupMetadata: () => get('/sync/backup/metadata'),
  // restore → { passphrase, backup_id }
  restore: (data) => post('/sync/restore', data),

  // Linked-device management.  `linkDevice` is normally invoked
  // implicitly by deviceApi.linkDevice on sign-in; the explicit
  // export is here for parity with Nunba and for testability.
  linkDevice: (data) => post('/sync/link-device', data),
  listDevices: () => get('/sync/devices'),
  unlinkDevice: (id) => del(`/sync/devices/${id}`),
};

// invitesApi — first-class community + conversation invites (Phase 7c.2).
// Polymorphic: caller passes parent_kind ('community' | 'conversation')
// and parent_id; the same endpoints handle both.  Three invite shapes:
//   1. Targeted user — pass invitee_id
//   2. Email invite  — pass invitee_email
//   3. Shareable     — neither; response.invite_code becomes the URL token
// Flag-gated server-side (invites_v2).
export const invitesApi = {
  send: ({ parent_kind, parent_id, invitee_id, invitee_email,
           role_offered, expires_in_days } = {}) =>
    post('/invites', {
      parent_kind, parent_id, invitee_id, invitee_email,
      role_offered, expires_in_days,
    }),
  accept: (invite_id) => post(`/invites/${invite_id}/accept`),
  reject: (invite_id) => post(`/invites/${invite_id}/reject`),
  listIncoming: (include_responded = false) =>
    get('/invites/incoming',
        include_responded ? { include_responded: 'true' } : undefined),
  resolveCode: (code) => get(`/invites/code/${code}`),
};

// --- MCP (Model Context Protocol) Server Registry ---
// Parity with Nunba mcpApi (services/socialApi.js:871).  Backend at
// HARTOS routes/api_mcp.py exposes server + tool listing for the
// MCPToolBrowser screen.  `discover` walks gossiped peer servers;
// `register` POSTs a server self-description for cataloguing.
export const mcpApi = {
  servers: (params) => get('/mcp/servers', params),
  tools: (serverId) => get(`/mcp/servers/${serverId}/tools`),
  register: (data) => post('/mcp/register', data),
  discover: (params) => get('/mcp/discover', params),
};

// --- Mailer (legacy mailer.hertzai.com — institution signup + OTP) ---
// Parity with Nunba mailerApi (services/socialApi.js:780).  Uses the
// legacy `_apiBase` directly (NOT the /api/social-prefixed endpoint
// resolver) because these routes live at the root of the mailer
// service.  The institution / B2B onboarding flow consumes these.
//
// NOTE: per task #262 the social-side of mailer (add_friend /
// block_user) has been migrated to HARTOS friendsApi.  These remaining
// mailer endpoints (OTP, institution registration) stay on the legacy
// service until B2B onboarding is re-designed against HARTOS auth.
const _mailerHeaders = async () => {
  const token = await getAccessToken().catch(() => null);
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
};

const _mailerPost = async (path, body) => {
  const headers = await _mailerHeaders();
  const res = await fetch(`${_apiBase}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return res.json();
};

export const mailerApi = {
  sendOtp: (data) => _mailerPost('/send_otp', data),
  validateOtp: (data) => _mailerPost('/validate_otp', data),
  createClient: (data) => _mailerPost('/createclient', data),
};

// --- Theme ---
// Parity with Nunba themeApi (services/socialApi.js:763).
// Backend: HARTOS routes/api_theme.py.  `apply` activates a preset
// for the caller's account; `customize` accepts partial overrides;
// `generate` runs the AI theme generator over a free-text prompt.
export const themeApi = {
  getPresets: () => get('/theme/presets'),
  getActive: () => get('/theme/active'),
  apply: (themeId) => post('/theme/apply', { theme_id: themeId }),
  customize: (overrides) => post('/theme/customize', overrides),
  getFonts: () => get('/theme/fonts'),
  generate: (description, basePreset) =>
    post('/theme/generate', { description, base_preset: basePreset }),
  getUserTheme: (userId) => get(`/users/${userId}/theme`),
};

// --- Marketing attribution (task #184 mobile parity) ---
// Mirrors Nunba landing-page adminApi.marketingStats / .marketingIntents.
// Backend: GET /api/social/marketing/stats (commit cbd0620) +
// /api/social/marketing/intents (commit 486e115).  Used by the
// MarketingFunnelCard RN component on the home feed to show
// channel-by-channel download conversion + by the marketing agent
// to pull ready-to-post intent URLs per platform.
export const marketingApi = {
  stats: (code) => get('/marketing/stats', code ? { code } : {}),
  intents: (platform) =>
    get('/marketing/intents', platform ? { platform } : {}),
};

// --- Marketplace ---
// Parity with Nunba marketplaceApi (services/socialApi.js:937).
// Backend: HARTOS routes/api_marketplace.py.  `listings` accepts
// {limit, offset, category, q} and returns
// {data: [...], meta: {has_more, total}}.  `hire` triggers an
// agent-handoff event by id (server emits select-agent dispatch).
export const marketplaceApi = {
  listings: (params) => get('/marketplace/listings', params),
  get: (id) => get(`/marketplace/listings/${id}`),
  create: (data) => post('/marketplace/listings', data),
  hire: (id, data) => post(`/marketplace/listings/${id}/hire`, data),
  reviews: (id) => get(`/marketplace/listings/${id}/reviews`),
  addReview: (id, data) => post(`/marketplace/listings/${id}/reviews`, data),
  categories: () => get('/marketplace/categories'),
};

export default encountersApi;
