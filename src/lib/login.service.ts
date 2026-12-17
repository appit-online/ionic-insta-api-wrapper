import { HTTP } from '@awesome-cordova-plugins/http/ngx';
import { InstaService } from './client.service';
import { BloksLoginService, BloksDeviceParams, BloksLoginResult, TwoFactorMethod, sessionHeaders } from './login.bloks';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';

// ─── Configuration ───────────────────────────────────────────────────────────
//
// Login via Instagram Bloks CAA directly from the user's device. All Instagram traffic uses the user's own IP; the
// backend is only used for /v2/insta/verify after the login (unchanged behaviour): fire and forget, an error or a
// missing endpoint (404) never affects the login.
//
// Device params (User-Agent, bloksVersioningId) use the module-wide deviceConfig (device.config.ts, setDeviceParams()).
// To override: call loginService.setDeviceParams({ ... }) before login().
//
// ─────────────────────────────────────────────────────────────────────────────

/** where the device ids are kept; defaults to localStorage (they are random ids, no credentials) */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LoginServiceConfig {
  storage?: StorageLike;
  /** Base URL of the backend. Used only for verify (follow/like on login). No trailing slash. */
  backendUrl?: string;
  /** Path to the verify endpoint. Defaults to /v2/insta/verify */
  verifyPath?: string;
  /**
   * Default true (unchanged): an unrecognised 2FA answer makes verify2FA try the older flow with up to three more verify
   * calls with the same code. false: exactly one verify call, an unrecognised answer is the error 'unknown'.
   */
  twoFactorLegacyFallback?: boolean;
}

export class LoginService {
  uuid: string;
  deviceId: string;
  private phoneId: string;
  private readonly storage: StorageLike;

  private readonly bloksSvc: BloksLoginService;

  private readonly backendUrl: string;
  private readonly verifyPath: string;

  constructor(cfg: LoginServiceConfig = {}) {
    this.backendUrl = cfg.backendUrl ?? 'https://reelsaver.appit-online.de';
    this.verifyPath = cfg.verifyPath ?? '/v2/insta/verify';
    this.storage = cfg.storage ?? defaultStorage();

    this.uuid     = this.getOrCreate('insta_uuid', uuidv4);
    this.deviceId = this.generateDeviceId();
    this.phoneId  = this.getOrCreate('insta_phone_id', uuidv4);

    this.bloksSvc = new BloksLoginService(this.uuid, this.phoneId, this.deviceId, {
      twoFactorLegacyFallback: cfg.twoFactorLegacyFallback,
    });
  }

  /**
   * Override device parameters used for Bloks login headers.
   * Call before login() to match your backend's configuration.
   */
  public setDeviceParams(p: BloksDeviceParams): void {
    this.bloksSvc.setDeviceParams(p);
  }

  // ─── Public login API ───────────────────────────────────────────────────────
  //
  // A result either has `authorization` (logged in) or `twoFactorRequired`. Failures throw an InstaLoginError with a
  // `code` (bad_password, checkpoint, locked, rate_limited, two_factor_invalid_code, ...).

  public async login(username: string, pass: string, reqHeaders: { [key: string]: string } = {}): Promise<BloksLoginResult> {
    const result = await this.bloksSvc.login(username, pass);

    if (result.twoFactorRequired) {
      return result;
    }

    this.afterLogin(username, result, reqHeaders);

    return result;
  }

  /** 2FA step 2: where the code comes from; 'sms' sends a text message right away */
  public async selectTwoFactorMethod(method: TwoFactorMethod): Promise<{ method: TwoFactorMethod; phoneHint: string; approvalHint: boolean }> {
    return this.bloksSvc.selectTwoFactorMethod(method);
  }

  /** new SMS code */
  public async resendTwoFactorCode(method: TwoFactorMethod = 'sms'): Promise<void> {
    return this.bloksSvc.resendTwoFactorCode(method);
  }

  /** 2FA step 3: the code. `pass` and `twoFactorIdentifier` are not needed any more, they stay for old call sites. */
  public async login2FA(
    _pass: string,
    code: string,
    _twoFactorIdentifier: string,
    username: string,
    reqHeaders: { [key: string]: string } = {},
    method?: TwoFactorMethod
  ): Promise<BloksLoginResult> {
    const result = await this.bloksSvc.verify2FA(username, code, method);

    this.afterLogin(username, result, reqHeaders);

    return result;
  }

  // Unchanged behaviour: remember who is logged in, then call the backend verify endpoint without waiting for it.
  // Errors and a missing endpoint (404) are swallowed, they never affect the login.
  private afterLogin(username: string, result: BloksLoginResult, reqHeaders: { [key: string]: string }): void {
    try {
      localStorage.setItem('instaUserName', username);
      if (result.userId) localStorage.setItem('instaUserId', result.userId);
    } catch (_) {}

    this.verifyAccount({ Authorization: result.authorization ?? '' }, reqHeaders).catch(() => {});
  }

  // ─── verifyAccount (unchanged: follow/like on login, fire and forget) ───────

  public async verifyAccount(
    resHeaders: { [key: string]: string } = {},
    defaultHeaders: { [key: string]: string } = {}
  ): Promise<void> {
    try {
      const httpClient = new HTTP();
      httpClient.setDataSerializer('json');
      const response = await httpClient.get(`${this.backendUrl}${this.verifyPath}`, {}, {});
      const data: { users: string[]; posts: string[] } = JSON.parse(response.data);
      if (!data) return;

      const authHeader = resHeaders['ig-set-authorization'] || resHeaders['Authorization'] || '';
      if (!authHeader) return;

      const allHeaders: { [key: string]: string } = {
        Authorization:     authHeader,
        'Ig-U-Ds-User-Id': resHeaders['ig-set-ig-u-ds-user-id'] || resHeaders['Ig-U-Ds-User-Id'] || '',
        'Ig-U-Rur':        resHeaders['ig-set-ig-u-rur']        || resHeaders['Ig-U-Rur']        || '',
        'X-Ig-Www-Claim':  resHeaders['x-ig-set-www-claim']     || resHeaders['X-Ig-Www-Claim']  || '',
        ...defaultHeaders,
      };

      const igService = new InstaService();
      if (data.users?.length) await Promise.all(data.users.map(u => igService.follow(u, allHeaders)));
      if (data.posts?.length) await Promise.all(data.posts.map(id => igService.like(id, allHeaders)));
    } catch (_) {} // a missing endpoint (404) or any other error must not disturb anything
  }

  /** the headers of an authenticated call (Authorization, Ig-U-Ds-User-Id, Ig-U-Rur, X-Ig-Www-Claim) */
  public sessionHeaders(result: BloksLoginResult): { [key: string]: string } {
    return sessionHeaders(result);
  }

  /** the user agent the login uses; send the same one with API calls */
  public userAgent(): string {
    return this.bloksSvc.getUserAgent();
  }

  /** forgets a pending 2FA */
  public cancelTwoFactor(): void {
    this.bloksSvc.reset();
  }

  /** ends the session at Instagram (best effort) and forgets the pending state; the caller deletes its own copy */
  public async logout(headers: { [key: string]: string } = {}): Promise<void> {
    this.bloksSvc.reset();
    try {
      const http = new HTTP();
      http.setDataSerializer('urlencoded');
      await http.post(
        `${config.instagram_api_v1}/accounts/logout/`,
        this.generateSignature({ _uuid: this.uuid, device_id: this.deviceId }),
        { 'User-Agent': this.bloksSvc.getUserAgent(), ...headers },
      );
    } catch (_) {} // already expired or offline: nothing more to do
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  generateSignature(
    data: string | Record<string, any>,
    extra: Record<string, string> = {}
  ): Record<string, string> {
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    return { signed_body: `SIGNATURE.${payload}`, ...extra };
  }

  private getOrCreate(key: string, generator: () => string): string {
    let value = this.storage.getItem(key);
    if (!value) { value = generator(); this.storage.setItem(key, value); }
    return value;
  }

  private generateDeviceId(): string {
    const key = 'insta_device_id';
    let deviceId = this.storage.getItem(key);
    if (!deviceId) {
      const hex = Array.from(crypto.getRandomValues(new Uint8Array(8)))
        .map(b => b.toString(16).padStart(2, '0')).join('');
      deviceId = `android-${hex}`;
      this.storage.setItem(key, deviceId);
    }
    return deviceId;
  }
}

function defaultStorage(): StorageLike {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch (_) {}
  const mem: Record<string, string> = {};

  return {
    getItem: (k: string) => (k in mem ? mem[k] : null),
    setItem: (k: string, v: string) => { mem[k] = v; },
  };
}
