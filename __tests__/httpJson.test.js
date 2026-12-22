/**
 * services/httpJson — the one place a fetch Response body is read as JSON
 * when the body may not be JSON (an HTML 404 page, an empty 204, a proxy
 * error).  socialApi carried this as a private `_safeJson`; deviceApi
 * needed the same guard, so it moved here (2026-10-14).
 */
const fs = require('fs');
const path = require('path');
const { safeJson } = require('../js/shared/services/httpJson');

describe('safeJson', () => {
  test('returns the parsed body', async () => {
    expect(await safeJson({ json: async () => ({ a: 1 }) })).toEqual({ a: 1 });
  });

  test('returns null when the body is not JSON (an HTML error page)', async () => {
    const response = { json: async () => { throw new SyntaxError('JSON Parse error: Unexpected character: <'); } };
    expect(await safeJson(response)).toBeNull();
  });
});

describe('no second copy', () => {
  test('socialApi imports safeJson instead of defining its own', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'shared', 'services', 'socialApi.js'), 'utf8');
    expect(src).not.toMatch(/const _safeJson\s*=/);
    expect(src).toMatch(/from '\.\/httpJson'/);
  });
});
