// Typed login errors, so the app can show a clear text per case instead of a raw Instagram response.
//
// Instagram answers with Bloks screens, not with stable error codes; the markers below are what the responses
// contained when this was written. They are matched on the lower-cased raw response and only after the response had
// no session and no 2FA context. Unknown responses stay 'unknown' (the app shows a generic text), never a wrong cause.

export type InstaLoginErrorCode =
  | 'bad_password'
  | 'invalid_username'
  | 'checkpoint'
  | 'captcha'
  | 'locked'
  | 'rate_limited'
  | 'two_factor_invalid_code'
  | 'two_factor_expired'
  | 'network'
  | 'unknown';

export class InstaLoginError extends Error {
  readonly code: InstaLoginErrorCode;
  /** where Instagram wants the user to confirm the login (checkpoint), when the response had one */
  readonly checkpointUrl?: string;
  readonly status?: number;
  /** short, redacted description of an answer nothing recognised (UI sentences only, no digits, no tokens); '' when none */
  readonly hint: string;
  /** names of the parameters a screen gives to the failing action (see identifiersNear), for the diagnosis log; [] when none */
  readonly params: string[];
  /** identifiers of the screens/actions of an answer nothing recognised (com.bloks.www....), for the diagnosis log; [] when none */
  readonly actions: string[];
  /** the structure around a key of an unrecognised answer, long tokens replaced by <T> (diagnosis); '' when none */
  readonly shape: string;

  constructor(code: InstaLoginErrorCode, message?: string, extra: { checkpointUrl?: string; status?: number; hint?: string; params?: string[]; actions?: string[]; shape?: string } = {}) {
    super(message || `ig: ${code}`);
    this.name = 'InstaLoginError';
    this.code = code;
    this.checkpointUrl = extra.checkpointUrl;
    this.status = extra.status;
    this.hint = extra.hint ?? '';
    this.params = extra.params ?? [];
    this.actions = extra.actions ?? [];
    this.shape = extra.shape ?? '';
    // ES2018 target: keep instanceof working for subclasses of Error
    Object.setPrototypeOf(this, InstaLoginError.prototype);
  }
}

const RATE = ['rate_limit', 'rate limit', 'try again later', 'wait a few minutes', 'too many', 'throttl'];
const LOCKED = ['account_disabled', 'disabled_account', 'has been disabled', 'has been suspended', 'account_suspended', 'account_locked', 'user_banned'];
const CAPTCHA = ['recaptcha', 'text_captcha', 'anti_scripting'];
const CHECKPOINT = ['checkpoint_required', 'challenge_required', 'checkpoint_url', 'suspicious_login', 'unusual_login', 'confirm_it_was_you', 'was this you', 'ig_challenge'];
const BAD_PASSWORD = ['incorrect_password', 'password_incorrect', 'bad_password', 'invalid_password', 'wrong_password', 'password you entered is incorrect', 'password was incorrect'];
const BAD_USER = ['invalid_user', 'user_not_found', 'invalid_username', "can't find an account", 'cannot_find_account'];
const BAD_CODE = ['code_incorrect', 'incorrect_code', 'invalid_code', 'wrong_code', 'invalid_verification_code', 'code you entered', 'code_invalid'];
const EXPIRED = ['code_expired', 'context_expired', 'session_expired', 'two_step_verification_expired'];

const has = (text: string, markers: string[]) => markers.some(m => text.includes(m));

/**
 * What went wrong, from the raw (JSON) response and the HTTP status. Returns null when nothing is recognised.
 * `phase: 'twoFactor'` also looks for a wrong or expired code.
 */
export function classifyLoginResponse(raw: string, status = 0, phase: 'login' | 'twoFactor' = 'login'): InstaLoginErrorCode | null {
  const text = String(raw || '').toLowerCase();

  if (status === 429 || has(text, RATE)) return 'rate_limited';
  if (has(text, LOCKED)) return 'locked';
  // a captcha belongs to this very sign in attempt (device and session of the app): solving it in a browser does not help
  if (has(text, CAPTCHA)) return 'captcha';
  if (has(text, CHECKPOINT)) return 'checkpoint';
  if (phase === 'twoFactor') {
    if (has(text, EXPIRED)) return 'two_factor_expired';
    if (has(text, BAD_CODE)) return 'two_factor_invalid_code';
  }
  if (has(text, BAD_PASSWORD)) return 'bad_password';
  if (has(text, BAD_USER)) return 'invalid_username';

  return null;
}

const HINT_KEYS = ['error_message', 'error_title', 'message', 'title', 'subtitle', 'text', 'body', 'description'];

/**
 * A short description of an answer that nothing recognised, for the diagnosis log of the app: only the readable sentences
 * of the screen (error title / message, up to 4), lower-cased, digits and everything but letters and basic punctuation
 * removed, 100 characters each. Values without a space are skipped (tokens, ids, markers), so no secret can pass.
 */
export function describeResponse(raw: string): string {
  const text = String(raw || '');
  const found: string[] = [];
  const pattern = new RegExp(`"(?:${HINT_KEYS.join('|')})"\\s*:\\s*"((?:[^"\\\\]|\\\\.){3,300})"`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && found.length < 4) {
    const clean = match[1]
      .replace(/\\u[0-9a-f]{4}|\\./gi, ' ')
      .toLowerCase()
      .replace(/[^a-z ,.'!?-]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100);
    if (clean.includes(' ') && !found.includes(clean)) {
      found.push(clean);
    }
  }

  return found.join(' | ');
}

/**
 * The names of the two-step-verification screens and actions a Bloks answer refers to (e.g. "...two_step_verification.verify_code.async"):
 * fixed identifiers, no user data. They show which call comes next (for instance an explicit "send code" step), for the diagnosis log.
 */
export function bloksActionNames(raw: string): string[] {
  const names = String(raw || '').match(/com\.bloks\.www\.two_step_verification\.[a-z0-9_.]{2,80}/gi) ?? [];

  return [...new Set(names.map(n => n.toLowerCase().replace(/\.+$/, '')))].slice(0, 12);
}

/**
 * Readable texts of a Bloks script (the quoted strings that look like a sentence: letters, spaces, basic punctuation, 3+ words),
 * up to 8, for the diagnosis of a screen that is not known yet ("Check your email" ...). Tokens and ids never look like this.
 */
export function screenTexts(raw: string): string[] {
  const text = String(raw || '').replace(/\\/g, '');
  const out: string[] = [];
  for (const m of text.matchAll(/["']([A-Za-z][A-Za-z ,.'!?:-]{11,140})["']/g)) {
    const t = m[1].trim();
    if ((t.match(/ /g)?.length ?? 0) >= 2 && !out.includes(t)) {
      out.push(t);
    }
    if (out.length >= 8) {
      break;
    }
  }

  return out;
}

/** Identifiers of any Bloks screen or action an answer refers to ("com.bloks.www.…"): fixed names, no user data, at most 12. */
export function bloksScreenNames(raw: string): string[] {
  const names = String(raw || '').match(/com\.bloks\.www\.[a-z0-9_.]{3,100}/gi) ?? [];

  return [...new Set(names.map(n => n.toLowerCase().replace(/\.+$/, '')))].slice(0, 12);
}

/**
 * The text around the first mention of `needle`, `radius` characters to each side, with every long word (20+ characters of
 * letters, digits and token symbols) replaced by "<T>": the structure (quotes, escaping, separators, field order) stays, values
 * do not. At most 520 characters (`radius` on each side of the needle, measured after the shortening); '' when the needle is missing. For the diagnosis of an answer in an unknown shape.
 */
export function shapeAround(raw: string, needle: string, radius = 90): string {
  const text = String(raw || '');
  const at = text.indexOf(needle);
  if (at < 0) {
    return '';
  }

  // Shorten the long tokens of a wide window FIRST, then cut around the needle: a token of 1000+ characters must not use up the
  // window (the structure behind it is what the diagnosis is about).
  const wide = text
    .slice(Math.max(0, at - 4000), at + needle.length + 4000)
    .replace(/[A-Za-z0-9_\-+/=.%~]{20,}/g, m => (/^[a-z_.]+$/.test(m) && m.length < 40 ? m : '<T>'));
  const where = wide.indexOf(needle);

  return wide.slice(Math.max(0, where - radius), where + needle.length + radius).slice(0, 520);
}

/**
 * Names of the fields whose value is a long token (60+ characters of letters, digits, "-", "_", "+", "/", "="): the context or
 * challenge handed from one screen to the next. Names only, never the value; at most 10. They show how a new kind of answer
 * names the context the login has to send back.
 */
export function longValueKeys(raw: string): string[] {
  const text = String(raw || '').replace(/\\"/g, '"');
  const found: string[] = [];
  const pattern = /([a-z][a-z0-9_]{2,60})"\s*[:,]\s*"[A-Za-z0-9_\-+/=]{60,}"/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null && found.length < 10) {
    const name = match[1].toLowerCase();
    if (!found.includes(name)) {
      found.push(name);
    }
  }

  return found;
}

/**
 * Names of the parameters a Bloks screen hands to an action: snake_case words within `radius` characters around the first
 * mention of `needle`. No values and no random-looking tokens (words with digits or very long parts are dropped), at most 30.
 * They show what a rejected call (FieldException) is missing: compare them with what the call sends.
 */
export function identifiersNear(raw: string, needle: string, radius = 1500): string[] {
  const text = String(raw || '');
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) {
    return [];
  }

  const window = text.slice(Math.max(0, at - radius), at + radius).toLowerCase();
  const tokens = window.match(/[a-z][a-z0-9_]{2,60}/g) ?? [];
  const readable = (t: string) => t.includes('_') && !/\d/.test(t) && t.split('_').every(part => part.length > 0 && part.length <= 14);

  return [...new Set(tokens.filter(readable))].slice(0, 30);
}

/**
 * The masked contact point ("masked_cp", e.g. "+***********47") a code screen names for the number the SMS goes to; the explicit
 * "send code" action needs it back. '' when the answer has none.
 */
export function extractMaskedContactPoint(raw: string): string {
  const text = String(raw || '').replace(/\\"/g, '"');
  const named = /masked_cp"?\s*[:,]\s*"([^"]{3,40})"/i.exec(text);
  if (named) {
    return named[1];
  }
  const shape = /\+?\*{4,}\d{2,4}/.exec(text);

  return shape ? shape[0] : '';
}

/** the checkpoint / challenge url inside a response, if any (only instagram.com or facebook.com, https) */
export function extractCheckpointUrl(raw: string): string {
  // Bloks answers nest strings: slashes and "%"/"&" arrive as \/ , \u0025 , \u0026 on several levels. Decode the unicode escapes, then drop the backslashes.
  const text = String(raw || '')
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\+/g, '');
  const match = /https:\/\/[a-z0-9.-]*(?:instagram|facebook)\.com\/[^"\s'`)]*(?:challenge|checkpoint|recaptcha)[^"\s'`)]*/i.exec(text);

  return match ? match[0] : '';
}

export type InstaActionErrorCode =
  | 'rate_limited'
  | 'challenge'
  | 'feedback_required'
  | 'login_required'
  | 'not_found'
  | 'network'
  | 'unknown';

/** Typed error of followUser()/likeMedia(): the app decides from `code` whether to stop (limit, challenge, session gone). */
export class InstaActionError extends Error {
  readonly code: InstaActionErrorCode;
  readonly status?: number;

  constructor(code: InstaActionErrorCode, message?: string, status?: number) {
    super(message || `ig: ${code}`);
    this.name = 'InstaActionError';
    this.code = code;
    this.status = status;
    Object.setPrototypeOf(this, InstaActionError.prototype);
  }
}

const ACTION_RATE = ['rate_limit', 'rate limit', 'try again later', 'wait a few minutes', 'too many', 'throttl'];
const ACTION_LOGIN = ['login_required', 'not logged in', 'user_has_logged_out', 'session expired'];
const ACTION_NOT_FOUND = ['media_not_found', 'media not found', 'user not found', 'user_not_found', 'no user found', "couldn't find"];

/** What a failed follow/like means, from the raw error (advanced-http `{status, error}` or an Error with the response text). */
export function classifyActionError(error: unknown): InstaActionErrorCode {
  const e = error as any;
  const status = Number(e?.status) || 0;
  let text = '';
  try {
    text = typeof e === 'string' ? e : [e?.message, typeof e?.error === 'string' ? e.error : JSON.stringify(e?.error ?? '')].join(' ');
  } catch {
    text = '';
  }
  text = text.toLowerCase();

  if (text.includes('feedback_required')) return 'feedback_required';
  if (text.includes('checkpoint_required') || text.includes('challenge_required')) return 'challenge';
  if (status === 429 || ACTION_RATE.some(m => text.includes(m))) return 'rate_limited';
  if (status === 401 || ACTION_LOGIN.some(m => text.includes(m))) return 'login_required';
  if (status === 404 || ACTION_NOT_FOUND.some(m => text.includes(m))) return 'not_found';
  if (status < 0 || status >= 500) return 'network';

  return 'unknown';
}
