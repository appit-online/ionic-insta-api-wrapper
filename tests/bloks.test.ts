jest.mock('@awesome-cordova-plugins/http/ngx', () => ({ HTTP: class {} }));

import {
  bloksExtract2FAContext,
  bloksExtractSession,
  analyzeApContext,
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


describe('bloksExtractApContext tolerant value list', () => {
  const token = 'Zx9'.repeat(30);

  it('reads the context even when other expressions sit between the strings or before them', () => {
    const lead = `ap.two_step_verification.entrypoint_async (f4i (dkc 'context_data' 'device_id' 'machine_id')`;
    expect(bloksExtractApContext(`${lead} (dkc '${token}' (ls.get 'x' 1) 'machine'))`)).toBe(token);
    expect(bloksExtractApContext(`${lead} (dkc (ls.first 'a') '${token}'))`)).toBe(token);
    // keys in another order
    expect(bloksExtractApContext(`ap.two_step_verification.entrypoint_async (f4i (dkc 'machine_id' 'context_data') (dkc 'm1' '${token}'))`)).toBe(token);
    // the fallback: a long quoted string right behind the key list
    expect(bloksExtractApContext(`${lead} some_wrapper '${token}' 'dev')`)).toBe(token);
    expect(bloksExtractApContext(`${lead} (dkc 'short' 'dev'))`)).toBe('');
  });
});

describe('bloksExtractApContext with real JSON.stringify nesting', () => {
  const token = 'AbC'.repeat(30);
  const script = `(bk.action.core.Foo 205184459000001) '${token}' (f4i (dkc 'context_data' 'device_id' 'machine_id') (dkc '${token}' 'android-0011223344556677' 'abcd-ef')) com.bloks.www.ap.two_step_verification.entrypoint_async`;

  it('finds the context in the script however deep the JSON string is nested', () => {
    const once = JSON.stringify({ layout: { action: script } });
    const twice = JSON.stringify({ a: JSON.stringify({ b: script }) });
    const thrice = JSON.stringify({ a: JSON.stringify({ b: JSON.stringify({ c: script }) }) });

    expect(bloksExtractApContext(once)).toBe(token);
    expect(bloksExtractApContext(twice)).toBe(token);
    expect(bloksExtractApContext(thrice)).toBe(token);
  });
});


describe('bloksExtractApContext with a very long context (as in the browser capture, 1200+ characters)', () => {
  it('finds a context of 1500 characters in the key/value script and in JSON-in-JSON', () => {
    const token = 'AWS_' + 'yIAF-wTf_p'.repeat(150);
    const script = `(eud 210345493400001) '${token}' (f4i (dkc 'context_data' 'device_id' 'machine_id') (dkc '${token}' 'android-0011223344556677' 'abcd-ef')) ap.two_step_verification.entrypoint_async`;

    expect(token.length).toBeGreaterThan(1200);
    expect(bloksExtractApContext(script)).toBe(token);
    expect(bloksExtractApContext(JSON.stringify({ a: JSON.stringify({ b: script }) }))).toBe(token);
  });
});


describe('bloksExtractApContext with the real structure of an accounts-center answer', () => {
  const token = 'AWS_' + 'yIAF-wTf_p'.repeat(150);
  // taken from a diagnosis log: the context ends with "|apas"; apostrophes arrive with a backslash in front (single level)
  const script = [
    "(fgx (e25 0) (e25 1) 'handle_async_action_result_end' (fom 13747)) (fgu (e25 0) (e25 1) 3 (fom 13704)))) (dkc (e25 10) (e25 11) (e25 8))) 40",
    "(esn (e24 (e25 0)) (dkc (e25 6))) 38 (e25 5)) (e25 9)))) 36707139 (eud 49479930000001) '" + token + "'",
    "(f4i (dkc 'context_data' 'device_id' 'machine_id') (dkc '" + token + "|apas' 'android-0011223344556677' 'abcd-ef-gh'))",
    "(f4i (dkc 'family_device_id' 'auth_secure_device_id') (dkc (fxl) '')) 'current-screen' (f6m 6) com.bloks.www.ap.two_step_verification.entrypoint_async",
  ].join(' ');

  it('reads the context including the "|apas" suffix with escaped apostrophes (single backslash level)', () => {
    const escaped = script.replace(/'/g, "\\'");
    expect(bloksExtractApContext(escaped)).toBe(token + '|apas');
  });

  it('reads it as plain text and inside JSON strings of different depth', () => {
    expect(bloksExtractApContext(script)).toBe(token + '|apas');
    expect(bloksExtractApContext(JSON.stringify({ a: script }))).toBe(token + '|apas');
    expect(bloksExtractApContext(JSON.stringify({ a: JSON.stringify({ b: script }) }))).toBe(token + '|apas');
  });
});


describe('analyzeApContext marks say where reading failed', () => {
  const lead = "ap.two_step_verification.entrypoint_async";
  const token = 'Zq'.repeat(40);

  it('names the step that failed', () => {
    expect(analyzeApContext('nothing').marks).toEqual(['ap_no_entry']);
    expect(analyzeApContext(`${lead} (dkc 'other' 'keys')`).marks).toEqual(['ap_no_key_list']);
    expect(analyzeApContext(`${lead} (f4i (dkc 'context_data') (e25 1))`).marks).toContain('ap_no_value_list');
    expect(analyzeApContext(`${lead} (f4i (dkc 'context_data') (dkc (ls.get 'x')))`).marks).toContain('ap_value_not_string');
    expect(analyzeApContext(`${lead} (f4i (dkc 'context_data') (dkc 'tiny'))`).marks).toContain('ap_value_short');
    expect(analyzeApContext(`${lead} (f4i (dkc 'context_data') (dkc '${token} with space'))`).marks).toContain('ap_value_space');
    expect(analyzeApContext(`${lead} (f4i (dkc 'context_data') (dkc '${token}'))`)).toEqual({ context: token, marks: [] });
  });
});


describe('bloksExtractApContext with double quotes (the real answer quotes the names with ")', () => {
  const token = 'AWS_' + 'yIAF-wTf_p'.repeat(150);
  const script = `(eud 11607121100001) "${token}" (f4i (dkc "context_data" "device_id" "machine_id") (dkc "${token}|apas" "android-0011223344556677" "abcd")) (f4i (dkc "family_device_id" "auth_secure_device_id") (dkc (fxl) "")) "current-screen" ap.two_step_verification.entrypoint_async`;

  it('reads the context out of the script with " and with \\" (JSON-in-JSON), the token keeps its suffix', () => {
    expect(bloksExtractApContext(script)).toBe(token + '|apas');
    expect(bloksExtractApContext(script.replace(/"/g, '\\"'))).toBe(token + '|apas');
    expect(bloksExtractApContext(JSON.stringify({ a: JSON.stringify({ b: script }) }))).toBe(token + '|apas');
    expect(analyzeApContext(script).marks).toEqual([]);
  });
});
