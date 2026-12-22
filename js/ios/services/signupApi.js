// iOS-only signup + OTP service (js/ios: not vendored from Android).
//
// On Android these calls live in native Java (SignLoginApi Retrofit,
// driven by OnboardingModule.signUp + the SignUpOTPVerification Activity).
// iOS has no native equivalent yet, so the same HTTP calls live here until
// OnboardingModule.signUp and an OTP screen are ported natively. Contract extracted from
// ~/AndroidStudioProjects/camera_branch_hevolve:
//   - api/SignLoginApi.java                 (endpoints)
//   - views/OnboardingModule.java signUp()  (register_student body)
//   - views/SignUpOTPVerification.java       (varify_otp body)
//   - models/gson/OtpResponse.java           (verify response)
//   - android/app/build.gradle               (base_url_SignLogin)
import axios from 'axios';

// = BuildConfig.base_url_SignLogin on Android. The signup/verify endpoints
// are pre-auth (no Bearer); the access_token is what verify returns.
const BASE_URL = 'https://azurekong.hertzai.com/data/';

const client = axios.create({
  baseURL: BASE_URL,
  timeout: 60000,
  headers: { 'Content-Type': 'application/json' },
});

// Registering the student is what triggers the OTP send. The server (FastAPI)
// rejects explicit null with 422 "none is not an allowed value", and an empty
// email with a 500 — it wants the field OMITTED when unset. Android sends this
// same body via org.json, whose put(key, null) silently drops the key, so only
// populated fields ever reach the server. We mirror that by omitting any
// null/undefined/empty value. Required by the server: name, phone_number,
// email_address, is_active, client_id, client_secret.
export async function registerStudent({ name, email, phone }) {
  const body = omitEmpty({
    name,
    email_address: email,
    phone_number: phone,
    is_active: 'true',
    client_id: 0,
    client_secret: 'none',
  });
  const { data } = await client.post('register_student', body);
  // RegistrationDTO: { response, detail, verification_method }
  return data || {};
}

// Drop null/undefined/empty-string values so they are omitted from the JSON
// body entirely (matching Android's org.json behaviour). 0 is kept.
function omitEmpty(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    out[k] = v;
  }
  return out;
}

// Verify the 4-digit code. `identifier` is the phone number, OR the email
// address when register_student reported verification_method === 'email'.
export async function verifyOtp({ identifier, otp }) {
  const body = { phone_number: identifier, otp };
  const { data } = await client.post('varify_otp', body); // endpoint is spelled "varify"
  // OtpResponse: { access_token, token_type, expires_in, refresh_token,
  //   user_id, favorite_teacher_id, preferred_language, name, detail,
  //   email_address, dob, phone_number }
  return data || {};
}

// A verify is successful iff the server returned a user_id. On failure it
// returns detail = "Wrong OTP" / "OTP Expired" and no user_id.
export function isVerifySuccess(otpResponse) {
  return !!otpResponse && otpResponse.user_id != null;
}

// Keychain tokens can survive uninstall while UserDefaults account IDs do
// not. Such a partial restore must request login, not open the Home screen.
export function isCompleteSession(token, userId) {
  return typeof token === 'string' && token.trim().length > 0 &&
    typeof userId === 'string' && userId.trim().length > 0;
}

// Silently mint a fresh access_token for an already-verified user, no OTP
// needed. There is no `refresh_token` STRING to redeem (client_credentials
// grants never issue one — see get_access_token in Hevolve's sql/otp.py),
// but the server exposes /refresh_tokens (plural) keyed by user_id alone:
// it just re-runs the same client_credentials call with that user's stored
// client_id/secret. 403 ("Please login first") if the account isn't
// verified — caller should fall back to sendLoginOtp in that case.
export async function refreshAccessToken(userId) {
  const { data } = await client.post('refresh_tokens', { user_id: Number(userId) });
  return data || {};
}

// Re-authenticate via OTP — fallback when refreshAccessToken() isn't
// available (e.g. account not yet verified). Re-sends an OTP to the
// identifier on file, verified via the same varify_otp call signup uses.
// Response is a plain detail string, e.g. "OTP sent to your email
// address ... and your phone number ...".
export async function sendLoginOtp(identifier) {
  const { data } = await client.post('login', { phone_number: identifier });
  return data || {};
}
