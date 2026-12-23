import { NativeModules, Platform } from 'react-native';
import { getAuthHeaders, getUserId } from './apiHelpers';
import AsyncStorage from '@react-native-async-storage/async-storage';
import endpointResolver from './endpointResolver';

// #266 — Deploy-mode-aware base URL resolution.  Lazy per-request
// via endpointResolver (PeerLink local > LAN > regional > cloud,
// 30s in-memory cache).  Legacy AsyncStorage path preserved as
// fallback for the rare case the resolver is unavailable.
let CHAT_BASE_URL = 'https://mailer.hertzai.com';
(async () => {
  try {
    const custom = await AsyncStorage.getItem('hevolve_api_base');
    if (custom) CHAT_BASE_URL = custom;
  } catch (_) {}
})();

// {url, source} from ONE resolver read: reading the source separately
// (getLastSource) gives null when invalidateCache() ran in between
// (apiFailure does on any 5xx or network failure), and a LAN turn then lost
// its long iOS wait.
const _resolveChatBase = async () => {
  try {
    const { url, source } = await endpointResolver.getApiBase();
    if (url) return { url: url.replace(/\/+$/, ''), source };
  } catch (_) {
    // Fall through to legacy.
  }
  return { url: CHAT_BASE_URL, source: null };
};

export const setBaseUrl = (custom) => {
  if (custom) CHAT_BASE_URL = custom;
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

// Auth lives in services/apiHelpers.js — see the note in socialApi.js.
// getAuthHeaders carries the credential the resolved node can verify (#111).
const getHeaders = getAuthHeaders;

const get = async (path, params) => {
  const [headers, { url: base }] = await Promise.all([
    getHeaders(),
    _resolveChatBase(),
  ]);
  const url = buildUrl(path, params, base);
  const response = await fetch(url, { method: 'GET', headers });
  return response.json();
};

/**
 * How long an iOS POST to the person's own desktop (source 'lan') waits.
 * fetch sets no timeout, so iOS gives the request its 60 s default: on
 * 2026-12-03 the desktop answered an iPhone "hi" in 66 s and the phone had
 * already shown "Could not reach the bot".  An agent turn on the desktop can
 * run its whole recipe first (14 min 22 s measured 2026-11-26), so it waits
 * 30 minutes.
 */
export const IOS_LAN_TURN_TIMEOUT_MS = 30 * 60 * 1000;

/** Only iOS calls to the LAN desktop wait longer; every other call keeps fetch. */
export const needsLongLanWait = (platformOs, source) =>
  platformOs === 'ios' && source === 'lan';

// fetch cannot carry a timeout through to iOS, XMLHttpRequest can
// (RCTNetworking sets it as the request's timeoutInterval).
const postWithTimeout = (url, headers, body, timeoutMs) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    Object.keys(headers || {}).forEach((k) => {
      if (headers[k] !== undefined && headers[k] !== null) {
        xhr.setRequestHeader(k, headers[k]);
      }
    });
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      try {
        resolve(JSON.parse(xhr.responseText));
      } catch (e) {
        reject(e);
      }
    };
    xhr.onerror = () => reject(new TypeError('Network request failed'));
    xhr.ontimeout = () => reject(new TypeError('Network request timed out'));
    xhr.send(body);
  });

const post = async (path, body) => {
  const [headers, { url: base, source }] = await Promise.all([
    getHeaders(),
    _resolveChatBase(),
  ]);
  const url = buildUrl(path, undefined, base);
  const payload = JSON.stringify(body);
  if (needsLongLanWait(Platform?.OS, source)) {
    return postWithTimeout(url, headers, payload, IOS_LAN_TURN_TIMEOUT_MS);
  }
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: payload,
  });
  return response.json();
};

export const chatApi = {
  chat: (data) => post('/chat', data),
  // data shape: { text, user_id, agent_id, agent_type, conversation_id, video_req, prompt_id, create_agent, autonomous_creation }

  getPrompts: (userId) => get('/prompts', { user_id: userId }),
  // returns: { prompts: [...], success: true }

  customGpt: (data) => post('/chat/custom_gpt', data),

  // List the user's custom bots (the "Your HevolveAI Agents" rail on
  // the Android Agents-tab — backed by HARTOS /getprompt_userid/ and
  // wired into the Java GetPromptListApi.getCustomChats).
  // Returns: array of { name, prompt, image_url, prompt_id, ... }
  getCustomBots: (userId) => get('/getprompt_userid/', { user_id: userId }),

  health: () => get('/backend/health'),
};

export default chatApi;
