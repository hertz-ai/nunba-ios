/**
 * Read a fetch Response body as JSON when it may not be JSON.
 *
 * A server answers some calls with something other than JSON: an HTML 404
 * page for a route it does not serve, an empty 204, a proxy's error page.
 * `response.json()` throws a SyntaxError on those, and a caller that only
 * wanted "the body, or nothing" had to carry its own try/catch.  socialApi
 * carried one as a private `_safeJson`; deviceApi needed the same guard
 * (2026-10-14), so the one copy lives here.
 *
 * @param {Response} response
 * @returns {Promise<any|null>} the parsed body, or null when it is not JSON
 */
export const safeJson = async (response) => {
  try {
    return await response.json();
  } catch (_) {
    return null;
  }
};

/**
 * Whether a socialApi-style reply is a failure.
 *
 * socialApi (and the other envelope services) answer an HTTP failure with
 * `{success: false, error}` instead of throwing, and a call that never got
 * an answer yields nothing at all.  This is the one check for "this reply
 * is a failure"; callers used to carry their own copy.
 *
 * @param {any} result
 * @returns {boolean}
 */
export const isFailedReply = (result) =>
  result == null || result.success === false || Boolean(result.error);

/**
 * Throw on a failed reply, with the server's message when it sent one;
 * otherwise return the reply's `data` (which may be empty: a caller that
 * needs a body checks for it itself).
 *
 * @param {any} result
 * @param {string} [failMessage] shown when the server sent no message
 * @returns {any} result.data
 */
export const requireSavedResponse = (
  result,
  failMessage = 'The server could not complete this request. Please retry.',
) => {
  if (isFailedReply(result)) {
    throw new Error(typeof result?.error === 'string' ? result.error : failMessage);
  }
  return result.data;
};

export default { safeJson, isFailedReply, requireSavedResponse };
