jest.mock('@awesome-cordova-plugins/http/ngx', () => ({ HTTP: class {} }));

import {
  bloksExtract2FAContext,
  bloksExtractSession,
  bloksExtractApContext,
  detectTwoFactorMethods,
  extractPhoneHint,
  sessionHeaders,
} from '../src/lib/login.bloks';

const token = 'IGT:2:' + Buffer.from(JSON.stringify({ ds_user_id: '4242', sessionid: 'x' })).toString('base64');

describe('bloksExtractSession', () => {
  it('reads token and user id from the body and rur/claim from the headers', () => {
    const raw = JSON.stringify({ layout: { token: `Bearer ${token}` } }).replace('Bearer ', '');
    const s = bloksExtractSession(raw, { 'IG-Set-IG-U-RUR': 'EAG,4242,1', 'x-ig-set-www-claim': 'hmac.AR3' });

    expect(s?.authorization).toBe(`Bearer ${token}`);
    expect(s?.userId).toBe('4242');
    expect(s?.rur).toBe('EAG,4242,1');
    expect(s?.wwwClaim).toBe('hmac.AR3');
  });

  it('falls back to the authorization header', () => {
    const s = bloksExtractSession('{}', { 'ig-set-authorization': `Bearer ${token}` });

    expect(s?.authorization).toBe(`Bearer ${token}`);
    expect(s?.userId).toBe('4242');
  });

  it('returns null without a session', () => {
    expect(bloksExtractSession('{"layout":{}}')).toBeNull();
  });

  it('sessionHeaders gives the four headers an API call needs', () => {
    expect(sessionHeaders({ authorization: 'Bearer a', userId: '1', rur: 'r', wwwClaim: 'c' })).toEqual({
      'Authorization': 'Bearer a',
      'Ig-U-Ds-User-Id': '1',
      'Ig-U-Rur': 'r',
      'X-Ig-Www-Claim': 'c',
    });
  });
});

describe('2FA helpers', () => {
  it('offers both methods when the response names neither, and backup codes always', () => {
    expect(detectTwoFactorMethods('{}')).toEqual(['totp', 'sms', 'backup_code']);
    // a random context token that happens to contain "sms" is no offer of SMS either
    expect(detectTwoFactorMethods('{"two_step_verification_context":"axjl6ocnbrjhaei1foht9vvbhmz40bjsmsbe1"}')).toEqual(['totp', 'sms', 'backup_code']);
    // the parameter name of every answer is no offer of SMS: the authenticator app stays selectable
    expect(detectTwoFactorMethods('"should_fallback_to_sms":false')).toEqual(['totp', 'sms', 'backup_code']);
  });

  it('offers only what the response mentions', () => {
    expect(detectTwoFactorMethods('..."totp"...')).toEqual(['totp', 'backup_code']);
    expect(detectTwoFactorMethods('...SMS...')).toEqual(['sms', 'backup_code']);
  });

  it('extracts the 2FA context only when it starts with AW', () => {
    const ctx = 'AW' + 'x'.repeat(60);

    const pad = ',"pad":"' + 'y'.repeat(150) + '"'; // the scanner needs text after the value (as real responses have)

    expect(bloksExtract2FAContext(`"two_step_verification_context":"${ctx}"${pad}`)).toBe(ctx);
    expect(bloksExtract2FAContext('"two_step_verification_context":"nope"' + 'y'.repeat(150))).toBe('');
  });

  it('reads a masked phone hint', () => {
    expect(extractPhoneHint('text sent to ** *** **12 now')).toContain('12');
    expect(extractPhoneHint('nothing here')).toBe('');
  });
});


describe('bloksExtractApContext', () => {
  it('reads context_data of an accounts-center entry point answer, escaped or not, else nothing', () => {
    const token = 'Q'.repeat(60);
    expect(bloksExtractApContext(`{"a":"ap.two_step_verification.entrypoint_async","context_data":"${token}"}`)).toBe(token);
    expect(bloksExtractApContext(`{"a":"{\\"x\\":\\"ap.two_step_verification.entrypoint_async\\",\\"context_data\\":\\"${token}\\"}"}`)).toBe(token);
    // nested twice (JSON inside JSON inside JSON): backslashes before the quotes pile up
    expect(bloksExtractApContext(`{"a":"{\\\\\\"b\\\\\\":\\\\\\"ap.two_step_verification.entrypoint_async\\\\\\",\\\\\\"context_data\\\\\\":\\\\\\"${token}\\\\\\"}"}`)).toBe(token);
    // as a pair in a list, with characters like % and . in the token
    expect(bloksExtractApContext(`["ap.two_step_verification.entrypoint_async","context_data","${token}.%~"]`)).toBe(`${token}.%~`);
    expect(bloksExtractApContext(`{"context_data":"${token}"}`)).toBe('');
    // Bloks script: a key list and a value list in the same order (as in the real answer of an accounts-center account)
    expect(bloksExtractApContext(`"ap.two_step_verification.entrypoint_async" (f4i (dkc 'context_data' 'device_id' 'machine_id') (dkc '${token}' 'android-0011223344556677' 'abc-def'))`)).toBe(token);
    expect(bloksExtractApContext(`\\"ap.two_step_verification.entrypoint_async\\" (f4i (dkc \\'machine_id\\' \\'context_data\\') (dkc \\'m1\\' \\'${token}\\'))`)).toBe(token);
    expect(bloksExtractApContext('')).toBe('');
  });
});
