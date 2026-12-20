// Bloks CAA login client: direct Instagram Bloks protocol, no backend proxy.
//
// Port of instlytics/backend/pkg/instago/auth.go + auth_bloks2fa.go.
// Calls b.i.instagram.com directly from the user's device so login uses the user's IP.
//
// Flow:
//   login()                    -> send_login_request -> session | { twoFactorRequired, methods }
//   selectTwoFactorMethod()    -> entrypoint -> (method_picker) -> method_picker.navigation.async (sms | totp | backup_code)
//   resendTwoFactorCode()      -> asks for a new SMS
//   verify2FA()                -> verify_code.async with the chosen challenge
//
// The password is only used to build the encrypted login request; it is never stored. The 2FA context lives in memory.
import { v4 as uuidv4 } from 'uuid';
import * as forge from 'node-forge';
import { HTTP } from '@awesome-cordova-plugins/http/ngx';
import { DEFAULT_DEVICE_CONFIG, DeviceParams, deviceConfig, mergeDeviceParams } from '../device.config';
import { bloksActionNames, bloksScreenNames, classifyLoginResponse, describeResponse, extractCheckpointUrl, extractMaskedContactPoint, identifiersNear, InstaLoginError, longValueKeys, screenTexts, shapeAround } from './errors';

export type TwoFactorMethod = 'sms' | 'totp' | 'backup_code';

/**
 * The ways Instagram sends an account through the sign-in verification. Each has its own reading of the answer; a new one is added
 * here, in `login()` (which way is it?) and in its own method, the classic one stays untouched.
 *  - classic: the answer carries `two_step_verification_context` (SMS, authenticator app, backup code)
 *  - accountsCenter: the answer names `ap.two_step_verification.entrypoint_async` with `context_data`; the entry point is followed and
 *    leads to the classic context
 */
export type LoginFlow = 'classic' | 'accountsCenter';

/** Spellings of the method name Instagram may expect, tried in order; the first one without a server field error is kept. */
export const CHALLENGE_NAMES: Record<TwoFactorMethod, string[]> = {
  sms: ['sms', 'SMS'],
  totp: ['totp', 'TOTP'],
  backup_code: ['backup_code', 'backup_codes', 'BACKUP_CODE', 'BACKUP_CODES', 'recovery_code'],
};

/** "payload returned is null ... FieldException": the request had a field Instagram did not accept (wrong name or value). */
export function isFieldError(raw: string, status: number): boolean {
  return status === 404 || /fieldexception|payload returned is null/i.test(String(raw || ''));
}

export interface BloksLoginResult {
  twoFactorRequired?: boolean;
  authorization?: string; // Bearer IGT:2:...
  userId?: string;
  /** ig-u-rur header of the login response (region routing), when Instagram sent one */
  rur?: string;
  /** x-ig-www-claim header of the login response, when Instagram sent one */
  wwwClaim?: string;
  /** 2FA only: the methods to offer, the likely one first */
  twoFactorMethods?: TwoFactorMethod[];
  /** 2FA only: where an SMS code goes, as far as Instagram shows it (e.g. "** *** **12") */
  phoneHint?: string;
  /** 2FA only: which way Instagram sent this account through the verification (for the diagnosis log) */
  flow?: LoginFlow;
}

export interface BloksResponse {
  body: any;
  headers: Record<string, string>;
  status: number;
}

const IG_API    = 'https://i.instagram.com/api/v1';
const BLOKS_API = 'https://b.i.instagram.com/api/v1';

export type BloksDeviceParams = DeviceParams;

export class BloksLoginService {
  private pubKey: string  = '';
  private pubKeyId: number = -1;
  private bloks2FAContext  = '';
  private bloks2FAScreenID = '';
  private twoFactorMethod: TwoFactorMethod | '' = '';
  /** the spelling of each method name that Instagram accepted in this sign in (default: the method name itself) */
  private challengeNames: Partial<Record<TwoFactorMethod, string>> = {};
  /** the number of the SMS as the code screen shows it ("+***********47"), sent back with "send code" */
  private maskedContactPoint = '';
  /** the last screens' answers of this sign in: the parameter names of a rejected action are read from them (diagnosis) */
  private screenSources: string[] = [];
  // per-instance overrides (LoginService.setDeviceParams); without them the module-wide deviceConfig applies
  private userAgentOverride?: string;
  private bloksVersionOverride?: string;
  // false: verify2FA sends exactly one verify call, an unknown answer is an 'unknown' error (no repeated code)
  private readonly legacyFallback: boolean;

  constructor(
    private readonly uuid: string,
    private readonly phoneId: string,
    private readonly androidDeviceId: string,
    options: { twoFactorLegacyFallback?: boolean } = {},
  ) {
    this.legacyFallback = options.twoFactorLegacyFallback !== false;
  }

  /**
   * Override device parameters fetched from the backend /api/details endpoint.
   * Call this before login() to ensure consistent headers with the backend.
   */
  setDeviceParams(p: BloksDeviceParams): void {
    if (p.bloksVersioningId) this.bloksVersionOverride = p.bloksVersioningId;
    if (p.version || p.userAgent) {
      this.userAgentOverride = mergeDeviceParams(DEFAULT_DEVICE_CONFIG, p).userAgent;
    }
  }

  private get userAgent(): string {
    return this.userAgentOverride ?? deviceConfig.get().userAgent;
  }

  private get bloksVersionId(): string {
    return this.bloksVersionOverride ?? deviceConfig.get().bloksVersionId;
  }

  /** the user agent the login uses (the app sends the same one with its API calls) */
  getUserAgent(): string {
    return this.userAgent;
  }

  /** forgets a pending 2FA (back to the first step, logout) */
  reset(): void {
    this.bloks2FAContext = '';
    this.challengeNames = {};
    this.maskedContactPoint = '';
    this.screenSources = [];
    this.bloks2FAScreenID = '';
    this.twoFactorMethod = '';
  }

  // ─── Public API ────────────────────────────────────────────────────────────

  async login(username: string, password: string): Promise<BloksLoginResult> {
    this.reset();
    await this.preLoginFlow();

    if (!this.pubKey || this.pubKeyId < 0) {
      await this.fetchPubKey();
    }
    if (!this.pubKey || this.pubKeyId < 0) {
      throw new InstaLoginError('network', 'ig: no password encryption key');
    }

    const encPass = this.encryptPassword(password, this.pubKey, this.pubKeyId);

    const params = {
      client_input_params: {
        contact_point:    username,
        password:         encPass,
        device_id:        this.androidDeviceId,
        family_device_id: this.phoneId,
        machine_id:       uuidv4(),
      },
      server_params: {
        waterfall_id:        uuidv4(),
        login_entry_point:   'logged_out',
        two_step_login_type: 'one_step_login',
      },
    };

    const resp = await this.bloksRequest(
      'bloks/apps/com.bloks.www.bloks.caa.login.async.send_login_request/',
      params,
      'IgApi: bloks/async_action/com.bloks.www.bloks.caa.login.async.send_login_request/',
    );

    const rawStr = JSON.stringify(resp.body);
    const twoFACtx = bloksExtract2FAContext(rawStr);

    if (twoFACtx) {
      this.bloks2FAContext  = twoFACtx;
      this.bloks2FAScreenID = bloksExtractScreenID(rawStr);
      const methods = detectTwoFactorMethods(rawStr);
      return { twoFactorRequired: true, twoFactorMethods: methods, phoneHint: extractPhoneHint(rawStr), flow: 'classic' };
    }

    // Some accounts are sent through the accounts-center variant of the verification ("ap.two_step_verification.entrypoint_async")
    // with its own context field ("context_data"): follow that entry point like the app does, then the usual flow can go on.
    const apContext = bloksExtractApContext(rawStr);
    if (apContext) {
      return this.followApEntrypoint(apContext);
    }

    const session = bloksExtractSession(rawStr, resp.headers);
    if (!session) {
      // the answer names the accounts-center entry point but its context could not be read: say so in the diagnosis
      const apMentioned = rawStr.includes('ap.two_step_verification.entrypoint_async');
      throw this.errorFrom(rawStr, resp.status, 'login', apMentioned ? ['ap_context_not_found', ...analyzeApContext(rawStr).marks] : []);
    }

    return session;
  }

  /** The entry point of the accounts-center verification; its answer should carry the usual two-step context. */
  private async followApEntrypoint(context: string): Promise<BloksLoginResult> {
    const resp = await this.bloksRequest(
      'bloks/apps/com.bloks.www.ap.two_step_verification.entrypoint_async/',
      {
        client_input_params: { device_id: this.androidDeviceId, machine_id: uuidv4() },
        server_params: { context_data: context, device_id: this.androidDeviceId, machine_id: uuidv4() },
      },
      'IgApi: bloks/async_action/com.bloks.www.ap.two_step_verification.entrypoint_async/',
    );
    const raw = JSON.stringify(resp.body);
    const ctx = bloksExtract2FAContext(raw);
    if (ctx) {
      this.bloks2FAContext = ctx;
      this.bloks2FAScreenID = bloksExtractScreenID(raw);

      return { twoFactorRequired: true, twoFactorMethods: detectTwoFactorMethods(raw), phoneHint: extractPhoneHint(raw), flow: 'accountsCenter' };
    }

    // still unknown: the error carries the readable description, screen names and parameter names of THIS answer (diagnosis)
    throw this.errorFrom(raw, resp.status, 'login', ['ap_followed']);
  }

  /**
   * Chooses where the code comes from. 'sms' makes Instagram send a text message now.
   * Call after login() returned twoFactorRequired; verify2FA() then uses the chosen method.
   */
  async selectTwoFactorMethod(method: TwoFactorMethod): Promise<{ method: TwoFactorMethod; phoneHint: string; approvalHint: boolean; hint: string; actions: string[]; screenStatus?: number; sendStatus?: number; challenge: string; params?: string[] }> {
    this.requireContext();

    const ep = await this.callEntrypoint();
    const epStr = JSON.stringify(ep.body);
    this.screenSources = [epStr];
    this.adoptContext(epStr);

    // Instagram may also ask to approve the login on a device that is already signed in; the app shows a hint then
    const approvalHint = bloksDetectAirwave(epStr);
    if (approvalHint) {
      await this.callMethodPicker();
    }

    let nav = await this.callMethodPickerNavigation(method);
    let navStr = JSON.stringify(nav.body);
    let challenge: string = method;
    for (const name of CHALLENGE_NAMES[method].slice(1)) {
      if (!isFieldError(navStr, nav.status)) {
        break;
      }
      nav = await this.callMethodPickerNavigation(name);
      navStr = JSON.stringify(nav.body);
      challenge = name;
    }
    if (isFieldError(navStr, nav.status)) {
      challenge = method;
    }
    this.challengeNames[method] = challenge;
    this.screenSources.push(navStr);
    this.adoptContext(navStr);
    const diagnosed: string[] = [];
    if (isFieldError(navStr, nav.status)) {
      diagnosed.push(...this.paramNames('method_picker.navigation'));
    }

    const failure = classifyLoginResponse(navStr, nav.status, 'twoFactor');
    if (failure && failure !== 'two_factor_invalid_code') {
      throw this.errorFrom(navStr, nav.status, 'twoFactor');
    }

    this.twoFactorMethod = method;

    let phoneHint = extractPhoneHint(navStr);
    let hint = describeResponse(navStr);
    let actions = bloksActionNames(navStr);

    // The picker answer only points to the screen "enter the code" (…enter_sms_code); like the app, open it: the text message is sent
    // when that screen is requested. A failure here is not fatal, the code step still works (the user can ask again).
    let screenStatus: number | undefined;
    let sendStatus: number | undefined;
    let sendChallenge = '';
    const screen = method === 'sms' ? actions.find(a => a.endsWith('.enter_sms_code')) : undefined;
    if (screen) {
      try {
        const shown = await this.callScreen(screen);
        screenStatus = shown.status;
        const shownStr = JSON.stringify(shown.body);
        this.screenSources.push(shownStr);
        this.adoptContext(shownStr);
        phoneHint = phoneHint || extractPhoneHint(shownStr);
        hint = [hint, describeResponse(shownStr)].filter(Boolean).join(' | ');
        actions = [...new Set([...actions, ...bloksActionNames(shownStr)])].slice(0, 12);

        // The code screen offers the explicit "send code" action (like the web page, where choosing the method and sending are two
        // steps): without it Instagram answers "ok" and sends nothing.
        const sendAction = actions.find(a => a.endsWith('.send_code.async'));
        this.maskedContactPoint = extractMaskedContactPoint(shownStr) || phoneHint;
        // the wizard shows where the code goes: the masked number of the code screen when the picker answer had none
        phoneHint = phoneHint || this.maskedContactPoint;
        if (sendAction) {
          try {
            let sent = await this.callSendCode(sendAction, challenge);
            let sentStr = JSON.stringify(sent.body);
            for (const name of CHALLENGE_NAMES[method].slice(1)) {
              if (!isFieldError(sentStr, sent.status)) {
                break;
              }
              sent = await this.callSendCode(sendAction, name);
              sentStr = JSON.stringify(sent.body);
              sendChallenge = name;
            }
            sendStatus = sent.status;
            if (isFieldError(sentStr, sent.status)) {
              diagnosed.push(...this.paramNames('send_code'));
            }
            this.adoptContext(sentStr);
            phoneHint = phoneHint || extractPhoneHint(sentStr);
            hint = [hint, describeResponse(sentStr)].filter(Boolean).join(' | ');
          } catch (e) {
            sendStatus = Number((e as { status?: number })?.status) || -1;
          }
        }
      } catch (e) {
        screenStatus = Number((e as { status?: number })?.status) || -1;
        hint = [hint, 'the code screen could not be opened'].filter(Boolean).join(' | ');
      }
    }

    return { method, phoneHint, approvalHint, hint, actions, ...(screenStatus !== undefined ? { screenStatus } : {}), ...(sendStatus !== undefined ? { sendStatus } : {}), challenge: [challenge, sendChallenge].filter(Boolean).join(' '), ...(diagnosed.length ? { params: [...new Set(diagnosed)].slice(0, 30) } : {}) };
  }

  /** asks for a new SMS code (authenticator and backup codes cannot be re-sent) */
  async resendTwoFactorCode(method: TwoFactorMethod = 'sms'): Promise<void> {
    if (method !== 'sms') {
      return;
    }
    await this.selectTwoFactorMethod('sms');
  }

  /** @param method the method chosen with selectTwoFactorMethod(); without one the older "try everything" flow runs */
  async verify2FA(username: string, code: string, method?: TwoFactorMethod): Promise<BloksLoginResult> {
    this.requireContext();
    const chosen = method || (this.twoFactorMethod || undefined);

    let unrecognised = '';
    let unrecognisedStatus = 0;
    if (chosen) {
      const r = await this.callVerifyCodeChallenge(code, this.challengeOf(chosen));
      const rStr = JSON.stringify(r.body);
      const session = bloksExtractSession(rStr, r.headers);
      if (session) { this.reset(); return session; }

      // a wrong code or an expired context is final: more attempts only risk a rate limit
      const known = classifyLoginResponse(rStr, r.status, 'twoFactor');
      if (known) throw this.errorFrom(rStr, r.status, 'twoFactor');
      unrecognised = rStr;
      unrecognisedStatus = r.status;
    }

    if (!this.legacyFallback) return this.verify2FAOnce(code, chosen, unrecognised, unrecognisedStatus);

    return this.verify2FAFallback(username, code, chosen);
  }

  // Single verify call without a method that was chosen before; a chosen method already had its one call above.
  private async verify2FAOnce(code: string, chosen?: TwoFactorMethod, rawAnswer = '', status = 0): Promise<BloksLoginResult> {
    if (!chosen) {
      const r = await this.callVerifyCode(code);
      const rStr = JSON.stringify(r.body);
      const session = bloksExtractSession(rStr, r.headers);
      if (session) { this.reset(); return session; }

      if (classifyLoginResponse(rStr, r.status, 'twoFactor')) throw this.errorFrom(rStr, r.status, 'twoFactor');
    }

    throw new InstaLoginError('unknown', 'ig: the code could not be verified', { status: status || undefined, hint: describeResponse(rawAnswer), params: isFieldError(rawAnswer, status) ? this.paramNames('verify_code') : [] });
  }

  // The flow of the first version (direct verify, entrypoint, authenticator), for responses nothing above recognised.
  private async verify2FAFallback(username: string, code: string, method?: TwoFactorMethod): Promise<BloksLoginResult> {
    // Attempt 1: direct verify_code
    try {
      const r1 = await this.callVerifyCode(code);
      const s1 = bloksExtractSession(JSON.stringify(r1.body), r1.headers);
      if (s1) { this.reset(); return s1; }
      const known = classifyLoginResponse(JSON.stringify(r1.body), r1.status, 'twoFactor');
      if (known) throw this.errorFrom(JSON.stringify(r1.body), r1.status, 'twoFactor');
    } catch (e) {
      if (e instanceof InstaLoginError) throw e;
    }

    // Attempt 2: entrypoint -> (airwave?) method_picker -> navigation.async
    const epResult = await this.callEntrypoint();
    const epStr = JSON.stringify(epResult.body);
    this.adoptContext(epStr);

    if (bloksDetectAirwave(epStr)) {
      await this.callMethodPicker();
      const nav = await this.callMethodPickerNavigation(method || 'totp');
      this.adoptContext(JSON.stringify(nav.body));
    }

    // Attempt 3: verify_code with the challenge, then with the screen id
    try {
      const r3 = await this.callVerifyCodeChallenge(code, this.challengeOf(method || 'totp'));
      const s3 = bloksExtractSession(JSON.stringify(r3.body), r3.headers);
      if (s3) { this.reset(); return s3; }
      const known = classifyLoginResponse(JSON.stringify(r3.body), r3.status, 'twoFactor');
      if (known) throw this.errorFrom(JSON.stringify(r3.body), r3.status, 'twoFactor');
    } catch (e) {
      if (e instanceof InstaLoginError) throw e;
    }

    const r4 = await this.callVerifyCode(code);
    const rawStr = JSON.stringify(r4.body);
    const s4 = bloksExtractSession(rawStr, r4.headers);
    if (!s4) throw this.errorFrom(rawStr, r4.status, 'twoFactor');
    this.reset();

    return s4;
  }

  // ─── Pre-login & key fetch ─────────────────────────────────────────────────

  private async preLoginFlow(): Promise<void> {
    try {
      const http = new HTTP();
      http.setDataSerializer('urlencoded');
      await http.post(
        `${IG_API}/launcher/sync/`,
        this.signedBody({ id: this.uuid, server_config_retrieval: '1' }),
        this.baseHeaders(),
      );
    } catch (_) {} // throttling errors are non-fatal
  }

  private async fetchPubKey(): Promise<void> {
    const http = new HTTP();
    http.setDataSerializer('urlencoded');
    try {
      const resp = await http.post(
        `${IG_API}/launcher/sync/`,
        this.signedBody({ id: this.uuid, server_config_retrieval: '1' }),
        this.baseHeaders(),
      );
      const h = lowerKeys(resp.headers);
      const k = h['ig-set-password-encryption-pub-key'] || '';
      const i = h['ig-set-password-encryption-key-id'];
      if (k && i) {
        this.pubKey   = k;
        this.pubKeyId = parseInt(i, 10);
      }
    } catch (err: any) {
      throw this.httpError(err);
    }
  }

  // ─── Bloks HTTP ────────────────────────────────────────────────────────────

  private async bloksRequest(
    endpoint: string,
    params: Record<string, any>,
    friendlyName: string,
  ): Promise<BloksResponse> {
    const http = new HTTP();
    http.setDataSerializer('urlencoded');

    const body = this.signedBody({
      params:              JSON.stringify(params),
      _uuid:               this.uuid,
      bk_client_context:   this.bkCtx(),
      bloks_versioning_id: this.bloksVersionId,
    });

    const headers = { ...this.baseHeaders(), 'X-FB-Friendly-Name': friendlyName };

    try {
      const resp = await http.post(`${BLOKS_API}/${endpoint}`, body, headers);
      const data = typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data;

      return { body: data, headers: lowerKeys(resp.headers), status: resp.status ?? 200 };
    } catch (err: any) {
      // 400/404 responses from Bloks still carry useful JSON: parse and return
      if (err?.status === 400 || err?.status === 404) {
        const raw = typeof err.error === 'string' ? err.error : JSON.stringify(err.error || {});
        let parsed: any = null;
        try { parsed = JSON.parse(raw); } catch (_) { parsed = raw; }

        return { body: parsed, headers: lowerKeys(err.headers), status: err.status };
      }
      throw this.httpError(err);
    }
  }

  private httpError(err: any): InstaLoginError {
    const status = Number(err?.status) || 0;
    if (status === 429) return new InstaLoginError('rate_limited', 'ig: http 429', { status });
    const raw = typeof err?.error === 'string' ? err.error : '';
    const known = classifyLoginResponse(raw, status);

    // cordova-plugin-advanced-http uses negative statuses for "no connection" / timeouts / TLS problems
    return new InstaLoginError(known || (status <= 0 || status >= 500 ? 'network' : 'unknown'), `ig: http ${status}`, { status });
  }

  private errorFrom(rawStr: string, status: number, phase: 'login' | 'twoFactor', marks: string[] = []): InstaLoginError {
    const code = classifyLoginResponse(rawStr, status, phase) || 'unknown';
    const url = code === 'checkpoint' || code === 'captcha' ? extractCheckpointUrl(rawStr) : '';

    // an answer nothing recognised: keep a redacted description for the diagnosis log (readable sentences and screen names only)
    const diagnosis = code === 'unknown'
      ? {
        hint: describeResponse(rawStr) || screenTexts(rawStr).join(' | '),
        actions: bloksScreenNames(rawStr),
        // what the unknown screen hands over: parameter names around its entry point, and the names of the long tokens (the context)
        // `marks` say which path the answer took (e.g. ap_context_not_found, ap_followed), the rest are names from the answer
        params: [...new Set([...marks, ...identifiersNear(rawStr, 'entrypoint'), ...identifiersNear(rawStr, 'two_step_verification'), ...longValueKeys(rawStr)])].slice(0, 30),
        // around the context of the accounts-center entry point, or (an answer that is already the next screen) around its screen name
        shape: shapeAround(rawStr, rawStr.includes('context_data') ? 'context_data' : 'login_challenges', 250),
      }
      : {};

    return new InstaLoginError(code, `ig: ${phase} failed (${code})`, { checkpointUrl: url || undefined, status, ...diagnosis });
  }

  private requireContext(): void {
    if (!this.bloks2FAContext) {
      throw new InstaLoginError('two_factor_expired', 'ig: no 2FA context, start the login again');
    }
  }

  private adoptContext(rawStr: string): void {
    const ctx = bloksExtract2FAContext(rawStr);
    if (ctx) this.bloks2FAContext = ctx;
    const sid = bloksExtractScreenID(rawStr);
    if (sid) this.bloks2FAScreenID = sid;
  }

  // ─── 2FA sub-calls ─────────────────────────────────────────────────────────

  private callEntrypoint(): Promise<BloksResponse> {
    const screenID = this.bloks2FAScreenID || 'qdnv2w:3';
    return this.bloksRequest(
      'bloks/apps/com.bloks.www.two_step_verification.entrypoint/',
      {
        client_input_params: { device_id: this.androidDeviceId, is_whatsapp_installed: 0, machine_id: uuidv4() },
        server_params: {
          two_step_verification_context: this.bloks2FAContext,
          flow_source:                   'two_factor_login',
          device_id:                     this.androidDeviceId,
          family_device_id:              this.phoneId,
          INTERNAL_INFRA_screen_id:      screenID,
        },
      },
      'IgApi: bloks/async_action/com.bloks.www.two_step_verification.entrypoint/',
    );
  }

  /** The explicit "send the code" action of the code screen (sends the text message for 'sms'). */
  private callSendCode(name: string, challenge: string): Promise<BloksResponse> {
    return this.bloksRequest(`bloks/apps/${name}/`, {
      client_input_params: {
        machine_id: uuidv4(),
        device_id: this.androidDeviceId,
        cloud_trust_token: null,
        block_store_machine_id: '',
        should_trust_device: false,
        family_device_id: this.phoneId,
        auth_secure_device_id: '',
        network_bssid: null,
      },
      server_params: {
        two_step_verification_context: this.bloks2FAContext,
        flow_source: 'two_factor_login',
        challenge,
        masked_cp: this.maskedContactPoint,
        spectra_reg_login_data: null,
        device_id: this.androidDeviceId,
        family_device_id: this.phoneId,
        INTERNAL_INFRA_screen_id: this.bloks2FAScreenID,
      },
    }, `IgApi: bloks/async_action/${name}/`);
  }

  private paramNames(action: string): string[] {
    return identifiersNear(this.screenSources.join(' '), action);
  }

  private challengeOf(method: TwoFactorMethod): string {
    return this.challengeNames[method] ?? method;
  }

  /** Opens a two-step-verification screen the previous answer pointed to (e.g. "enter the SMS code"). */
  private callScreen(name: string): Promise<BloksResponse> {
    return this.bloksRequest(`bloks/apps/${name}/`, {
      client_input_params: { device_id: this.androidDeviceId, is_whatsapp_installed: 0, machine_id: uuidv4() },
      server_params: {
        two_step_verification_context: this.bloks2FAContext,
        flow_source: 'two_factor_login',
        device_id: this.androidDeviceId,
        family_device_id: this.phoneId,
        INTERNAL_INFRA_screen_id: this.bloks2FAScreenID,
      },
    }, `IgApi: bloks/async_action/${name}/`);
  }

  private callMethodPicker(): Promise<BloksResponse> {
    return this.bloksRequest(
      'bloks/apps/com.bloks.www.two_step_verification.method_picker/',
      {
        client_input_params: { device_id: this.androidDeviceId, is_whatsapp_installed: 0, machine_id: uuidv4() },
        server_params: {
          two_step_verification_context: this.bloks2FAContext,
          flow_source:                   'two_factor_login',
          device_id:                     this.androidDeviceId,
          family_device_id:              this.phoneId,
          INTERNAL_INFRA_screen_id:      this.bloks2FAScreenID,
        },
      },
      'IgApi: bloks/async_action/com.bloks.www.two_step_verification.method_picker/',
    );
  }

  private callMethodPickerNavigation(method: string): Promise<BloksResponse> {
    return this.bloksRequest(
      'bloks/apps/com.bloks.www.two_step_verification.method_picker.navigation.async/',
      {
        client_input_params: { selected_method: method, cloud_trust_token: null, network_bssid: null },
        server_params: {
          two_step_verification_context: this.bloks2FAContext,
          flow_source:                   'two_factor_login',
          should_fallback_to_sms:        false,
          device_id:                     this.androidDeviceId,
          family_device_id:              this.phoneId,
          INTERNAL_INFRA_screen_id:      this.bloks2FAScreenID,
        },
      },
      'IgApi: bloks/async_action/com.bloks.www.two_step_verification.method_picker.navigation.async/',
    );
  }

  private callVerifyCode(code: string): Promise<BloksResponse> {
    return this.bloksRequest(
      'bloks/apps/com.bloks.www.two_step_verification.verify_code.async/',
      {
        client_input_params: {
          code,
          device_id:              this.androidDeviceId,
          family_device_id:       this.phoneId,
          machine_id:             uuidv4(),
          should_trust_device:    0,
          cloud_trust_token:      null,
          network_bssid:          null,
          auth_secure_device_id:  '',
          block_store_machine_id: '',
        },
        server_params: {
          two_step_verification_context: this.bloks2FAContext,
          flow_source:                   'two_factor_login',
          device_id:                     this.androidDeviceId,
          INTERNAL_INFRA_screen_id:      this.bloks2FAScreenID,
        },
      },
      'IgApi: bloks/async_action/com.bloks.www.two_step_verification.verify_code.async/',
    );
  }

  private callVerifyCodeChallenge(code: string, method: string): Promise<BloksResponse> {
    return this.bloksRequest(
      'bloks/apps/com.bloks.www.two_step_verification.verify_code.async/',
      {
        client_input_params: {
          code,
          machine_id:             uuidv4(),
          device_id:              this.androidDeviceId,
          cloud_trust_token:      null,
          block_store_machine_id: '',
          should_trust_device:    false,
          family_device_id:       this.phoneId,
          auth_secure_device_id:  '',
          network_bssid:          null,
        },
        server_params: {
          two_step_verification_context: this.bloks2FAContext,
          flow_source:                   'two_factor_login',
          challenge:                     method,
          device_id:                     this.androidDeviceId,
          spectra_reg_login_data:        null,
        },
      },
      'IgApi: bloks/async_action/com.bloks.www.two_step_verification.verify_code.async/',
    );
  }

  // ─── Headers & body helpers ────────────────────────────────────────────────

  private baseHeaders(): Record<string, string> {
    return {
      'User-Agent':                  this.userAgent,
      'X-Bloks-Version-Id':          this.bloksVersionId,
      'X-Bloks-Is-Layout-RTL':       'false',
      'X-Bloks-Is-Panorama-Enabled': 'true',
      'X-IG-App-ID':                 deviceConfig.get().appId,
      'X-IG-Device-ID':              this.uuid,
      'X-IG-Family-Device-ID':       this.phoneId,
      'X-IG-Android-ID':             this.androidDeviceId,
      'X-IG-WWW-Claim':              '0',
      'X-IG-Connection-Type':        'WIFI',
      'X-IG-Capabilities':           '3brTv10=',
      'Content-Type':                'application/x-www-form-urlencoded; charset=UTF-8',
      'Accept-Language':             'en-US',
      'X-FB-HTTP-Engine':            'Liger',
      'X-FB-Client-IP':              'True',
      'X-FB-Server-Cluster':         'True',
    };
  }

  private signedBody(data: Record<string, any>): Record<string, string> {
    return { signed_body: `SIGNATURE.${JSON.stringify(data)}` };
  }

  private bkCtx(): string {
    return JSON.stringify({ bloks_version: this.bloksVersionId, styles_id: 'instagram' });
  }

// ─── Password encryption (same as legacy flow) ────────────────────────────

  private encryptPassword(password: string, pubKeyBase64: string, pubKeyVersion: number): string {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const pemText   = forge.util.decode64(pubKeyBase64);
    const publicKey = forge.pki.publicKeyFromPem(pemText);
    const aesKey    = forge.random.getBytesSync(32);
    const encKey    = publicKey.encrypt(aesKey, 'RSAES-PKCS1-V1_5');
    const iv        = forge.random.getBytesSync(12);
    // @ts-ignore
    const aad    = forge.util.createBuffer(timestamp, 'raw');
    const cipher = forge.cipher.createCipher('AES-GCM', aesKey);
    // @ts-ignore
    cipher.start({ iv, additionalData: aad, tagLength: 128 });
    cipher.update(forge.util.createBuffer(password, 'utf8'));
    cipher.finish();
    const full = cipher.output.getBytes() + cipher.mode.tag.getBytes();
    const ct   = full.slice(0, full.length - 16);
    const tag  = full.slice(full.length - 16);
    const lsb  = String.fromCharCode(encKey.length & 0xff, (encKey.length >> 8) & 0xff);
    const payload = String.fromCharCode(1) + String.fromCharCode(pubKeyVersion) + iv + lsb + encKey + tag + ct;
    return `#PWD_INSTAGRAM:4:${timestamp}:${forge.util.encode64(payload)}`;
  }
}

// ─── Standalone parse helpers (exported for tests) ───────────────────────────

export function bloksExtract2FAContext(rawStr: string): string {
  const marker = 'two_step_verification_context';
  const idx = rawStr.indexOf(marker);
  if (idx === -1) return '';
  const search = rawStr.slice(idx + marker.length);
  for (let i = 0; i < search.length - 100; i++) {
    if (search[i] !== '"') continue;
    const end = search.indexOf('"', i + 1);
    if (end > i + 50) {
      const val = search.slice(i + 1, end).replace(/\\$/, '');
      if (val.startsWith('AW')) return val;
    }
  }
  return '';
}

/**
 * The context of the accounts-center verification: the long token behind "context_data" in an answer that names
 * "ap.two_step_verification.entrypoint_async". '' when the answer is not of that kind.
 */
export function bloksExtractApContext(rawStr: string): string {
  return analyzeApContext(rawStr).context;
}

/**
 * Same reading as bloksExtractApContext, plus marks that say WHERE it failed (for the diagnosis log of an answer in an unknown
 * shape): ap_no_entry, ap_no_key_list, ap_no_value_list, ap_value_not_string, ap_value_short, ap_value_space, ap_fallback_failed.
 */
export function analyzeApContext(rawStr: string): { context: string; marks: string[] } {
  // Bloks answers nest JSON in strings, sometimes several levels deep: drop every backslash so quotes are plain quotes
  const text = String(rawStr || '').replace(/\\/g, '');
  if (!text.includes('ap.two_step_verification.entrypoint_async')) {
    return { context: '', marks: ['ap_no_entry'] };
  }

  // (1) as a JSON member or a pair in a list: "context_data":"…" / "context_data","…"
  const member = /context_data"\s*[:,]\s*"([^"\s]{30,})"/.exec(text);
  if (member) {
    return { context: member[1], marks: [] };
  }

  // (2) Bloks script: a dict is built from a list of keys and a list of values in the same order, e.g.
  //     (f4i (dkc 'context_data' 'device_id' 'machine_id') (dkc '<context>' '<device>' '<machine>'))
  //     The value list may hold other expressions between the strings, so it is read element by element.
  const marks = new Set<string>();
  const keyList = /\(dkc\s+((?:(?:'[^']*'|"[^"]*")\s*)+)\)/g;
  let found: RegExpExecArray | null;
  while ((found = keyList.exec(text)) !== null) {
    const names = found[1].match(/'[^']*'|"[^"]*"/g)?.map(k => k.slice(1, -1)) ?? [];
    const at = names.indexOf('context_data');
    if (at < 0) {
      continue;
    }

    const rest = text.slice(found.index + found[0].length);
    const values = rest.match(/^\s*\(dkc\s+([\s\S]*)/);
    if (!values) {
      marks.add('ap_no_value_list');
    } else {
      const element = bloksScriptElement(values[1], at);
      if (!element) {
        marks.add('ap_value_not_string');
      } else if (element.length < 30) {
        marks.add('ap_value_short');
      } else if (/\s/.test(element)) {
        marks.add('ap_value_space');
      } else {
        return { context: element, marks: [] };
      }
    }

    // (3) fallback: the first long quoted string right behind the key list is the context
    const near = /['"]([^'"\s]{30,})['"]/.exec(rest.slice(0, 4000));
    if (near) {
      return { context: near[1], marks: [] };
    }
    marks.add('ap_fallback_failed');
  }

  return { context: '', marks: marks.size ? [...marks] : ['ap_no_key_list'] };
}

/** The n-th element of a Bloks script list body: a quoted string (returned) or any other expression (skipped, balanced). '' if it is not a string. */
function bloksScriptElement(body: string, index: number): string {
  let i = 0;
  let seen = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i++;
    if (i >= body.length || body[i] === ')') return '';

    let element = '';
    let isString = false;
    if (body[i] === "'" || body[i] === '"') {
      const end = body.indexOf(body[i], i + 1);
      if (end < 0) return '';
      element = body.slice(i + 1, end);
      isString = true;
      i = end + 1;
    } else if (body[i] === '(') {
      let depth = 0;
      while (i < body.length) {
        if (body[i] === "'" || body[i] === '"') {
          const end = body.indexOf(body[i], i + 1);
          if (end < 0) return '';
          i = end;
        } else if (body[i] === '(') {
          depth++;
        } else if (body[i] === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
    } else {
      while (i < body.length && !/[\s)]/.test(body[i])) i++;
    }

    if (seen === index) {
      return isString ? element : '';
    }
    seen++;
  }

  return '';
}

export function bloksExtractScreenID(rawStr: string): string {
  const marker = 'INTERNAL_INFRA_screen_id';
  const idx = rawStr.indexOf(marker);
  if (idx === -1) return '';
  const search = rawStr.slice(idx + marker.length);
  for (let i = 0; i < search.length - 20; i++) {
    if (search[i] !== '"') continue;
    const end = search.indexOf('"', i + 1);
    if (end > i + 2 && end < i + 30) {
      const val = search.slice(i + 1, end).replace(/\\$/, '');
      if (val.includes(':')) return val;
    }
  }
  return '';
}

export function bloksDetectAirwave(rawStr: string): boolean {
  return rawStr.includes('has_been_allowed') ||
         rawStr.includes('approve_from_another_device') ||
         rawStr.includes('AIRWAVE') ||
         rawStr.includes('airwave');
}

export function bloksExtractSession(rawStr: string, headers: Record<string, string> = {}): BloksLoginResult | null {
  const h = lowerKeys(headers);
  let token = '';

  const igtMarker = 'IGT:2:';
  const idx = rawStr.indexOf(igtMarker);
  if (idx !== -1) {
    let end = rawStr.length;
    for (let i = idx; i < rawStr.length; i++) {
      if (rawStr[i] === '"' || rawStr[i] === '\\') { end = i; break; }
    }
    token = rawStr.slice(idx, end);
  } else {
    // some responses carry the session only in the headers
    const fromHeader = (h['ig-set-authorization'] || '').replace(/^Bearer /i, '');
    if (fromHeader.startsWith(igtMarker)) token = fromHeader;
  }
  if (!token) return null;

  const authorization = `Bearer ${token}`;

  // Parse userId from the IGT token itself (IGT:2:BASE64 -> JSON with ds_user_id)
  let userId = '';
  const lastColon = token.lastIndexOf(':');
  if (lastColon > 0) {
    try {
      const decoded = atob(token.slice(lastColon + 1));
      const parsed = JSON.parse(decoded);
      if (parsed.ds_user_id) userId = String(parsed.ds_user_id);
    } catch (_) {}
  }

  // Fallback: header, then search raw string for ds_user_id
  if (!userId) userId = h['ig-set-ig-u-ds-user-id'] || '';
  if (!userId) {
    const uidMarker = '"ds_user_id":"';
    const uidIdx = rawStr.indexOf(uidMarker);
    if (uidIdx !== -1) {
      const uStart = uidIdx + uidMarker.length;
      const uEnd   = rawStr.indexOf('"', uStart);
      if (uEnd > uStart) userId = rawStr.slice(uStart, uEnd);
    }
  }

  return {
    authorization,
    userId,
    rur: h['ig-set-ig-u-rur'] || '',
    wwwClaim: h['x-ig-set-www-claim'] || '',
  };
}

/** the headers every call after the login needs, from a login result */
export function sessionHeaders(result: BloksLoginResult): Record<string, string> {
  return {
    'Authorization': result.authorization || '',
    'Ig-U-Ds-User-Id': result.userId || '',
    'Ig-U-Rur': result.rur || '',
    'X-Ig-Www-Claim': result.wwwClaim || '',
  };
}

/** which 2FA methods to offer, the one the response points to first; backup codes always work */
export function detectTwoFactorMethods(rawStr: string): TwoFactorMethod[] {
  // "should_fallback_to_sms" is a parameter name of every 2FA answer, not an offer of the SMS method
  // Long words without a space are tokens and contexts (random letters, they can contain "sms" or "totp" by chance), no offer
  const text = rawStr.toLowerCase().replace(/should_fallback_to_sms/g, '').replace(/[a-z0-9_\-+/=]{24,}/g, ' ');
  const totp = text.includes('totp') || text.includes('authentication_app') || text.includes('auth_app');
  const sms = text.includes('sms') || text.includes('text_message');
  const methods: TwoFactorMethod[] = [];

  if (totp) methods.push('totp');
  if (sms) methods.push('sms');
  // nothing recognised: let the user choose between both
  if (!totp && !sms) methods.push('totp', 'sms');
  // the response names the default as "sms" more often than not when both appear: SMS first then
  if (totp && sms && /"selected_method"\s*:\s*"sms"|default_method\W+sms/.test(text)) methods.reverse();
  methods.push('backup_code');

  return methods;
}

/** "** *** **12"-like hint of the phone number the SMS goes to, '' when the response shows none */
export function extractPhoneHint(rawStr: string): string {
  const match = /(?:\*{2,}|\u2022{2,}|\u00b7{2,})[\s\u2022\u00b7*-]*\d{2,4}/.exec(rawStr);

  return match ? match[0].trim() : '';
}

function lowerKeys(headers: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return out;
  Object.keys(headers).forEach(k => { out[k.toLowerCase()] = String(headers[k]); });

  return out;
}
