// The whole sign-in / 2FA flow against scripted (reconstructed) Bloks answers. The answers are modelled on the markers the
// parser looks for; they are NOT recorded from the real service, so this proves the state handling of the library,
// not that Instagram answers this way.
import * as forge from 'node-forge';

type Reply = { data?: any; status?: number; headers?: Record<string, string>; fail?: { status: number; error?: string; headers?: Record<string, string> } };
const mockCalls: string[] = [];
let mockRoutes: Record<string, Reply[]> = {};

jest.mock('@awesome-cordova-plugins/http/ngx', () => ({
  HTTP: class {
    setDataSerializer() {}
    async post(url: string, _body: any, _headers: any) {
      const key = Object.keys(mockRoutes).find(k => url.includes(k));
      mockCalls.push(url);
      if (!key) throw { status: 404, error: '{}' };
      const queue = mockRoutes[key];
      const reply = queue.length > 1 ? queue.shift()! : queue[0];
      if (reply.fail) throw reply.fail;
      return { status: reply.status ?? 200, headers: reply.headers ?? {}, data: typeof reply.data === 'string' ? reply.data : JSON.stringify(reply.data ?? {}) };
    }
  },
}));

import { BloksLoginService } from '../src/lib/login.bloks';
import { InstaLoginError } from '../src/lib/errors';
import { LoginService } from '../src/lib/login.service';

const pem = forge.pki.publicKeyToPem(forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 }).publicKey);
const syncReply: Reply = { headers: { 'IG-Set-Password-Encryption-Pub-Key': forge.util.encode64(pem), 'IG-Set-Password-Encryption-Key-Id': '7' } };
const ctx = 'AW' + 'x'.repeat(70);
const pad = ',"pad":"' + 'y'.repeat(160) + '"';
const token = 'IGT:2:' + Buffer.from(JSON.stringify({ ds_user_id: '4242', sessionid: 's' })).toString('base64');
const LOGIN = 'send_login_request';
const ENTRY = 'two_step_verification.entrypoint';
const PICK = 'method_picker.navigation.async';
const PICKER = 'two_step_verification.method_picker/';
const VERIFY = 'verify_code.async';

const twoFactorAnswer = { layout: `"two_step_verification_context":"${ctx}"${pad} sms totp ** *** **12 INTERNAL_INFRA_screen_id":"abc:3"` };
const sessionHeaders = { 'IG-Set-IG-U-RUR': 'EAG,4242,17', 'x-ig-set-www-claim': 'hmac.AR3' };

function service(options?: { twoFactorLegacyFallback?: boolean }) {
  return new BloksLoginService('uuid', 'phone', 'android-0011223344556677', options);
}

function setup(routes: Record<string, Reply[]>) {
  mockCalls.length = 0;
  mockRoutes = { 'launcher/sync': [syncReply], ...routes };
}

const count = (needle: string) => mockCalls.filter(u => u.includes(needle)).length;
const fails = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e as InstaLoginError; }
  throw new Error('expected a failure');
};

describe('sign in', () => {
  it('a correct login without 2FA gives authorization, user id, rur and claim', async () => {
    setup({ [LOGIN]: [{ data: { layout: `"${token}"` }, headers: sessionHeaders }] });
    const r = await service().login('mia', 'pw');

    expect(r.authorization).toBe(`Bearer ${token}`);
    expect(r.userId).toBe('4242');
    expect(r.rur).toBe('EAG,4242,17');
    expect(r.wwwClaim).toBe('hmac.AR3');
  });

  it('a wrong password is bad_password and starts no 2FA calls', async () => {
    setup({ [LOGIN]: [{ data: { layout: '"error":"incorrect_password"' }, status: 400 }] });
    const e = await fails(service().login('mia', 'bad'));

    expect(e.code).toBe('bad_password');
    expect(count(ENTRY)).toBe(0);
  });

  it('an unknown user is invalid_username', async () => {
    setup({ [LOGIN]: [{ data: { layout: '"error":"invalid_user"' } }] });
    expect((await fails(service().login('nobody', 'pw'))).code).toBe('invalid_username');
  });

  it('a checkpoint carries the challenge url (instagram host only)', async () => {
    setup({ [LOGIN]: [{ data: { checkpoint_required: true, url: 'https://i.instagram.com/challenge/1/abc/' } }] });
    const e = await fails(service().login('mia', 'pw'));

    expect(e.code).toBe('checkpoint');
    expect(e.checkpointUrl).toBe('https://i.instagram.com/challenge/1/abc/');
  });

  it('a disabled account is locked, HTTP 429 is rate_limited, a lost connection is network', async () => {
    setup({ [LOGIN]: [{ data: { layout: '"account_disabled"' } }] });
    expect((await fails(service().login('mia', 'pw'))).code).toBe('locked');

    setup({ [LOGIN]: [{ fail: { status: 429, error: '' } }] });
    expect((await fails(service().login('mia', 'pw'))).code).toBe('rate_limited');

    setup({ [LOGIN]: [{ fail: { status: -4, error: 'timeout' } }] });
    const net = await fails(service().login('mia', 'pw'));
    expect(net.code).toBe('network');
  });

  it('an answer nothing recognises stays "unknown" (never a wrong cause)', async () => {
    setup({ [LOGIN]: [{ data: { layout: '"something":"new"' } }] });
    expect((await fails(service().login('mia', 'pw'))).code).toBe('unknown');
  });
});

describe('accounts-center verification (ap.two_step_verification)', () => {
  const AP = 'ap.two_step_verification.entrypoint_async';
  const apToken = 'Z'.repeat(80);
  const apAnswer = { layout: `"com.bloks.www.${AP}" "server_params":{"context_data":"${apToken}","device_id":"x"}` };

  it('an answer that points to the accounts-center entry point is followed and gives the usual two-step context', async () => {
    setup({ [LOGIN]: [{ data: apAnswer }], [AP]: [{ data: { layout: `"two_step_verification_context":"${ctx}"${pad} sms totp` } }] });
    const r = await service().login('mia', 'pw');

    expect(r.twoFactorRequired).toBe(true);
    expect(r.flow).toBe('accountsCenter');
    expect(count(AP)).toBe(1);
  });

  it('if the entry point answers with something unknown, the error carries the diagnosis of that answer', async () => {
    setup({ [LOGIN]: [{ data: apAnswer }], [AP]: [{ data: { layout: '"com.bloks.www.ap.two_step_verification.screen_x" "context_data_next":"' + 'Y'.repeat(80) + '"' } }] });
    const e = await fails(service().login('mia', 'pw'));

    expect(e.code).toBe('unknown');
    expect(e.actions).toContain('com.bloks.www.ap.two_step_verification.screen_x');
    expect(e.params).toContain('ap_followed');
  });
});

describe('captcha of the accounts center', () => {
  const AP = 'ap.two_step_verification.entrypoint_async';
  const apToken = 'Z'.repeat(80);
  const captcha = { layout: '"com.bloks.www.ap.two_step_verification.entrypoint_async" (fy2 \\"https:\\\\/\\\\/www.instagram.com\\\\/auth_platform\\\\/recaptcha\\\\/?apc=AbC\\\\u00257Capas&b=2\\")' };

  it('the answer of the entry point is the error "captcha" and carries the page to open', async () => {
    setup({ [LOGIN]: [{ data: { layout: `"com.bloks.www.${AP}" "server_params":{"context_data":"${apToken}"}` } }], [AP]: [{ data: captcha }] });
    const e = await fails(service().login('mia', 'pw'));

    expect(e.code).toBe('captcha');
    expect(e.checkpointUrl).toBe('https://www.instagram.com/auth_platform/recaptcha/?apc=AbC%7Capas&b=2');
  });
});

describe('accounts-center verification diagnosis marks', () => {
  const AP = 'ap.two_step_verification.entrypoint_async';

  it('an answer that names the entry point but whose context cannot be read says ap_context_not_found', async () => {
    setup({ [LOGIN]: [{ data: { layout: `"com.bloks.www.${AP}" "context_data":"short"` } }] });
    const e = await fails(service().login('mia', 'pw'));

    expect(e.code).toBe('unknown');
    expect(e.params).toContain('ap_context_not_found');
  });
});

describe('2FA', () => {
  async function startTwoFactor(svc = service()) {
    setup({ [LOGIN]: [{ data: twoFactorAnswer }], [ENTRY]: [{ data: { layout: `"two_step_verification_context":"${ctx}"${pad}` } }], [PICK]: [{ data: { layout: `sent ** *** **12 "two_step_verification_context":"${ctx}"${pad}` } }] });
    const r = await svc.login('mia', 'pw');

    return { svc, r };
  }

  it('asks for a code: methods (SMS, authenticator, backup code) and the phone hint', async () => {
    const { r } = await startTwoFactor();

    expect(r.twoFactorRequired).toBe(true);
    expect(r.twoFactorMethods).toEqual(expect.arrayContaining(['sms', 'totp', 'backup_code']));
    expect(r.phoneHint).toContain('12');
    expect(r.flow).toBe('classic');
    expect(r.authorization).toBeUndefined();
  });

  it('method choice SMS: sends via the picker navigation and returns the phone hint, no approval hint', async () => {
    const { svc } = await startTwoFactor();
    const picked = await svc.selectTwoFactorMethod('sms');

    expect(picked).toEqual({ method: 'sms', phoneHint: expect.stringContaining('12'), approvalHint: false, hint: expect.any(String), actions: expect.any(Array), challenge: 'sms' });
    expect(count(PICK)).toBe(1);
  });

  it('SMS: when the picker answer points to the "enter the SMS code" screen, that screen is opened (the SMS is sent then)', async () => {
    const { svc } = await startTwoFactor();
    mockRoutes[PICK] = [{ data: { layout: `"com.bloks.www.two_step_verification.enter_sms_code" "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.enter_sms_code/'] = [{ data: { layout: `code sent to ** *** **12 "two_step_verification_context":"${ctx}"${pad}` } }];
    const picked = await svc.selectTwoFactorMethod('sms');

    expect(count('two_step_verification.enter_sms_code/')).toBe(1);
    expect(picked.phoneHint).toContain('12');
    expect(picked.screenStatus).toBe(200);
    expect(picked.actions).toContain('com.bloks.www.two_step_verification.enter_sms_code');
  });

  it('SMS: when the code screen offers send_code.async, it is called (the explicit "send code" step)', async () => {
    const { svc } = await startTwoFactor();
    mockRoutes[PICK] = [{ data: { layout: `"com.bloks.www.two_step_verification.enter_sms_code" "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.enter_sms_code/'] = [{ data: { layout: `"com.bloks.www.two_step_verification.send_code.async" "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.send_code.async/'] = [{ data: { layout: `code sent to ** *** **12 "two_step_verification_context":"${ctx}"${pad}` } }];
    const picked = await svc.selectTwoFactorMethod('sms');

    expect(count('two_step_verification.send_code.async/')).toBe(1);
    expect(picked.sendStatus).toBe(200);
    expect(picked.phoneHint).toContain('12');
  });

  it('diagnosis: a send-code call Instagram rejects with a field error reports the parameter names of that action', async () => {
    const { svc } = await startTwoFactor();
    const field = { data: { layout: 'payload returned is null. a server error fieldexception occured' }, status: 404 };
    mockRoutes[PICK] = [{ data: { layout: `"com.bloks.www.two_step_verification.enter_sms_code" "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.enter_sms_code/'] = [{ data: { layout: `"com.bloks.www.two_step_verification.send_code.async" "server_params":{"masked_cp":"+***********47","spectra_reg_login_data":null} "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.send_code.async/'] = [field, field];
    const picked = await svc.selectTwoFactorMethod('sms');

    expect(picked.sendStatus).toBe(404);
    expect(picked.params).toEqual(expect.arrayContaining(['masked_cp', 'spectra_reg_login_data']));
  });

  it('SMS: an error answer of the code screen does not break the method choice, other methods never open it', async () => {
    const { svc } = await startTwoFactor();
    mockRoutes[PICK] = [{ data: { layout: `"com.bloks.www.two_step_verification.enter_sms_code" "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes['two_step_verification.enter_sms_code/'] = [{ data: {}, status: 500 }];
    const picked = await svc.selectTwoFactorMethod('sms');
    expect(picked.method).toBe('sms');

    mockRoutes[PICK] = [{ data: { layout: `"com.bloks.www.two_step_verification.enter_sms_code" "two_step_verification_context":"${ctx}"${pad}` } }];
    const before = count('two_step_verification.enter_sms_code/');
    await svc.selectTwoFactorMethod('totp');
    expect(count('two_step_verification.enter_sms_code/')).toBe(before);
  });

  it('a method name Instagram rejects with a server field error is retried with the next spelling and verify uses the accepted one', async () => {
    const { svc } = await startTwoFactor();
    const field = { data: { layout: 'payload returned is null. a server error fieldexception occured' }, status: 404 };
    const ok = { data: { layout: `ok "two_step_verification_context":"${ctx}"${pad}` } };
    mockRoutes[PICK] = [field, field, ok];
    const picked = await svc.selectTwoFactorMethod('backup_code');

    expect(picked.challenge).toBe('BACKUP_CODE');
    expect(count(PICK)).toBe(3);

    mockRoutes[VERIFY] = [{ data: { layout: `"${token}"` }, headers: sessionHeaders }];
    await svc.verify2FA('mia', '12345678', 'backup_code');
    expect(mockCalls.filter(u => u.includes(VERIFY)).length).toBe(1);
  });

  it('an approval on another device is reported as approvalHint', async () => {
    const { svc } = await startTwoFactor();
    mockRoutes[ENTRY] = [{ data: { layout: `approve_from_another_device "two_step_verification_context":"${ctx}"${pad}` } }];
    mockRoutes[PICKER] = [{ data: {} }];
    const picked = await svc.selectTwoFactorMethod('totp');

    expect(picked.approvalHint).toBe(true);
    expect(count(PICKER)).toBe(1);
  });

  it('resend works for SMS only: authenticator and backup codes send nothing', async () => {
    const { svc } = await startTwoFactor();
    const before = mockCalls.length;
    await svc.resendTwoFactorCode('totp');
    await svc.resendTwoFactorCode('backup_code');

    expect(mockCalls.length).toBe(before);
    await svc.resendTwoFactorCode('sms');
    expect(count(PICK)).toBe(1);
  });

  it('the right code ends in the finished login result (authorization, userId, rur, claim)', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('totp');
    mockRoutes[VERIFY] = [{ data: { layout: `"${token}"` }, headers: sessionHeaders }];
    const r = await svc.verify2FA('mia', '123456', 'totp');

    expect(r).toEqual({ authorization: `Bearer ${token}`, userId: '4242', rur: 'EAG,4242,17', wwwClaim: 'hmac.AR3' });
    // the context is gone afterwards: a second code needs a new login
    expect((await fails(svc.verify2FA('mia', '123456', 'totp'))).code).toBe('two_factor_expired');
  });

  it('a wrong code is final: invalid_code after ONE verify call (no attempt storm)', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('sms');
    mockRoutes[VERIFY] = [{ data: { layout: '"error":"code_incorrect"' }, status: 400 }];
    const e = await fails(svc.verify2FA('mia', '000000', 'sms'));

    expect(e.code).toBe('two_factor_invalid_code');
    expect(count(VERIFY)).toBe(1);
  });

  it('an expired code/context is two_factor_expired; no context at all is the same', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('sms');
    mockRoutes[VERIFY] = [{ data: { layout: '"error":"code_expired"' } }];
    expect((await fails(svc.verify2FA('mia', '000000', 'sms'))).code).toBe('two_factor_expired');

    expect((await fails(service().verify2FA('mia', '123456', 'sms'))).code).toBe('two_factor_expired');
    expect((await fails(service().selectTwoFactorMethod('sms'))).code).toBe('two_factor_expired');
  });

  it('a checkpoint after the code is reported as checkpoint', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('sms');
    mockRoutes[VERIFY] = [{ data: { layout: '"challenge_required"' } }];

    expect((await fails(svc.verify2FA('mia', '123456', 'sms'))).code).toBe('checkpoint');
  });

  it('rate limit while verifying is rate_limited (HTTP 429)', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('sms');
    mockRoutes[VERIFY] = [{ fail: { status: 429, error: '' } }];

    expect((await fails(svc.verify2FA('mia', '123456', 'sms'))).code).toBe('rate_limited');
  });

  it('cancelTwoFactor (reset) forgets the context', async () => {
    const { svc } = await startTwoFactor();
    svc.reset();

    expect((await fails(svc.verify2FA('mia', '123456', 'sms'))).code).toBe('two_factor_expired');
  });

  it('GAP (documented): an answer nothing recognises makes the library try the older flow, i.e. several more verify calls with the same code', async () => {
    const { svc } = await startTwoFactor();
    await svc.selectTwoFactorMethod('sms');
    mockRoutes[VERIFY] = [{ data: { layout: '"something":"new"' } }];
    mockRoutes[ENTRY] = [{ data: { layout: `"two_step_verification_context":"${ctx}"${pad}` } }];
    const e = await fails(svc.verify2FA('mia', '123456', 'sms'));

    expect(e.code).toBe('unknown');
    expect(count(VERIFY)).toBeGreaterThan(1);
  });

  describe('twoFactorLegacyFallback: false (exactly one verify call)', () => {
    const unknownAnswer = { data: { layout: '"something":"new"' } };
    const mem = () => { const m: Record<string, string> = {}; return { getItem: (k: string) => m[k] ?? null, setItem: (k: string, v: string) => { m[k] = v; } }; };

    it('an unrecognised answer is the error unknown after ONE verify call, no entrypoint', async () => {
      const { svc } = await startTwoFactor(service({ twoFactorLegacyFallback: false }));
      await svc.selectTwoFactorMethod('sms');
      mockRoutes[VERIFY] = [unknownAnswer];
      const entryBefore = count(ENTRY);
      const e = await fails(svc.verify2FA('mia', '123456', 'sms'));

      expect(e.code).toBe('unknown');
      expect(count(VERIFY)).toBe(1);
      expect(count(ENTRY)).toBe(entryBefore);
    });

    it('without a chosen method it is also one call', async () => {
      const { svc } = await startTwoFactor(service({ twoFactorLegacyFallback: false }));
      mockRoutes[VERIFY] = [unknownAnswer];
      const e = await fails(svc.verify2FA('mia', '123456'));

      expect(e.code).toBe('unknown');
      expect(count(VERIFY)).toBe(1);
    });

    it('a known wrong code and a right code behave as before', async () => {
      const { svc } = await startTwoFactor(service({ twoFactorLegacyFallback: false }));
      await svc.selectTwoFactorMethod('sms');
      mockRoutes[VERIFY] = [{ data: { layout: '"error":"code_incorrect"' }, status: 400 }];
      expect((await fails(svc.verify2FA('mia', '000000', 'sms'))).code).toBe('two_factor_invalid_code');

      mockRoutes[VERIFY] = [{ data: { layout: `"${token}"` }, headers: sessionHeaders }];
      expect((await svc.verify2FA('mia', '123456', 'sms')).userId).toBe('4242');
    });

    it('LoginService passes the option on, and defaults to the old flow', async () => {
      for (const [option, wantMore] of [[false, false], [undefined, true]] as const) {
        const login = new LoginService({ storage: mem(), twoFactorLegacyFallback: option });
        setup({ [LOGIN]: [{ data: twoFactorAnswer }], [ENTRY]: [{ data: { layout: `"two_step_verification_context":"${ctx}"${pad}` } }], [PICK]: [{ data: { layout: `sent ** *** **12 "two_step_verification_context":"${ctx}"${pad}` } }] });
        await login.login('mia', 'pw');
        await login.selectTwoFactorMethod('sms');
        mockRoutes[VERIFY] = [unknownAnswer];
        await fails(login.login2FA('pw', '123456', '', 'mia', {}, 'sms'));

        expect(count(VERIFY) > 1).toBe(wantMore);
      }
    });
  });
});
