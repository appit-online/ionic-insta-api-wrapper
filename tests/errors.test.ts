import { screenTexts, shapeAround, longValueKeys, bloksScreenNames, extractMaskedContactPoint, identifiersNear, bloksActionNames, describeResponse, classifyLoginResponse, extractCheckpointUrl, InstaLoginError } from '../src/lib/errors';

describe('classifyLoginResponse', () => {
  it('knows a wrong password', () => {
    expect(classifyLoginResponse('{"error":"incorrect_password"}')).toBe('bad_password');
    expect(classifyLoginResponse('The password you entered is incorrect.')).toBe('bad_password');
  });

  it('knows a checkpoint and prefers it over a wrong password text', () => {
    expect(classifyLoginResponse('{"message":"checkpoint_required","checkpoint_url":"/challenge/1/"}')).toBe('checkpoint');
    expect(classifyLoginResponse('challenge_required incorrect_password')).toBe('checkpoint');
  });

  it('knows a locked account', () => {
    expect(classifyLoginResponse('Your account has been disabled')).toBe('locked');
    expect(classifyLoginResponse('{"error_type":"account_disabled"}')).toBe('locked');
  });

  it('knows rate limiting from the text and from the status', () => {
    expect(classifyLoginResponse('Please wait a few minutes before you try again')).toBe('rate_limited');
    expect(classifyLoginResponse('', 429)).toBe('rate_limited');
  });

  it('knows an unknown user', () => {
    expect(classifyLoginResponse('{"error":"invalid_user"}')).toBe('invalid_username');
  });

  it('knows wrong and expired 2FA codes only in the 2FA phase', () => {
    expect(classifyLoginResponse('{"error":"code_incorrect"}', 0, 'twoFactor')).toBe('two_factor_invalid_code');
    expect(classifyLoginResponse('{"error":"code_expired"}', 0, 'twoFactor')).toBe('two_factor_expired');
    expect(classifyLoginResponse('{"error":"code_incorrect"}', 0, 'login')).toBeNull();
  });

  it('returns null for anything else, never a wrong cause', () => {
    expect(classifyLoginResponse('')).toBeNull();
    expect(classifyLoginResponse('{"status":"ok","layout":{}}')).toBeNull();
  });
});

describe('extractCheckpointUrl', () => {
  it('finds an instagram challenge url, also json-escaped', () => {
    expect(extractCheckpointUrl('{"url":"https:\\/\\/i.instagram.com\\/challenge\\/123\\/abc\\/"}')).toBe('https://i.instagram.com/challenge/123/abc/');
  });

  it('ignores foreign hosts and plain http', () => {
    expect(extractCheckpointUrl('https://evil.example/challenge/1')).toBe('');
    expect(extractCheckpointUrl('http://www.instagram.com/challenge/1')).toBe('');
  });
});

describe('InstaLoginError', () => {
  it('keeps its code and works with instanceof', () => {
    const e = new InstaLoginError('checkpoint', 'x', { checkpointUrl: 'https://i.instagram.com/challenge/1' });

    expect(e instanceof InstaLoginError).toBe(true);
    expect(e instanceof Error).toBe(true);
    expect(e.code).toBe('checkpoint');
    expect(e.checkpointUrl).toContain('/challenge/');
  });
});


describe('describeResponse (diagnosis hint of an unrecognised answer)', () => {
  it('keeps only readable sentences, lower-cased, without digits', () => {
    const raw = JSON.stringify({ a: { error_title: "Something went wrong", error_message: "Please try again 123456 later!", token: 'abcdefTOKEN123', id: 'x_y_z' } });
    expect(describeResponse(raw)).toBe('something went wrong | please try again later!');
  });

  it('skips single words (tokens, ids) and returns an empty string for nothing readable', () => {
    expect(describeResponse(JSON.stringify({ message: 'Bearer', title: 'abc123def' }))).toBe('');
    expect(describeResponse('')).toBe('');
  });
});


describe('bloksActionNames (diagnosis of the next call)', () => {
  it('lists the two-step-verification identifiers of an answer once, lower-cased, without user data', () => {
    const raw = '{"a":"com.bloks.www.two_step_verification.verify_code.async","b":"com.bloks.www.two_step_verification.send_code.async.","c":"com.bloks.www.two_step_verification.verify_code.async","d":"token=abc123"}';
    expect(bloksActionNames(raw)).toEqual([
      'com.bloks.www.two_step_verification.verify_code.async',
      'com.bloks.www.two_step_verification.send_code.async',
    ]);
    expect(bloksActionNames('')).toEqual([]);
  });
});




describe('extractMaskedContactPoint (the number the SMS goes to, as Instagram shows it)', () => {
  it('reads masked_cp, escaped or not, else the masked shape, else nothing', () => {
    expect(extractMaskedContactPoint('{"masked_cp":"+***********47","x":1}')).toBe('+***********47');
    expect(extractMaskedContactPoint('{"a":"{\\"masked_cp\\":\\"+***********47\\"}"}')).toBe('+***********47');
    expect(extractMaskedContactPoint('sent to +*********12 now')).toBe('+*********12');
    expect(extractMaskedContactPoint('nothing here')).toBe('');
  });
});


describe('identifiersNear (parameter names a screen gives to an action)', () => {
  it('keeps readable snake_case names near the needle, drops values, random tokens and far words', () => {
    const raw = '{"far_away_word":1}' + ' '.repeat(3000) + '"send_code","server_params":{"masked_cp":"+49123","spectra_reg_login_data":null,"qz9_abcdef_x1":"v","two_step_verification_context":"abc"}';
    const found = identifiersNear(raw, 'send_code', 500);

    expect(found).toEqual(expect.arrayContaining(['server_params', 'masked_cp', 'spectra_reg_login_data', 'two_step_verification_context']));
    expect(found).not.toContain('far_away_word');
    expect(found.some(f => /\d/.test(f))).toBe(false);
    expect(identifiersNear(raw, 'not_present')).toEqual([]);
  });
});


describe('bloksScreenNames (screens an unrecognised answer refers to)', () => {
  it('lists com.bloks.www identifiers once, lower-case', () => {
    const raw = '{"a":"com.bloks.www.bloks.caa.login.async.send_login_request","b":"COM.BLOKS.WWW.caa.login.error_screen.","c":"com.bloks.www.bloks.caa.login.async.send_login_request","d":"hello world 123"}';
    expect(bloksScreenNames(raw)).toEqual(['com.bloks.www.bloks.caa.login.async.send_login_request', 'com.bloks.www.caa.login.error_screen']);
    expect(bloksScreenNames('')).toEqual([]);
  });
});


describe('longValueKeys (names of the fields that carry a long token)', () => {
  it('returns the field names, once, never the token', () => {
    const token = 'A'.repeat(70);
    const raw = `{"a_context":"${token}","b":"short","c":{"challenge_context":"${token}"},"a_context2":"x"}`;
    const found = longValueKeys(raw);

    expect(found).toEqual(['a_context', 'challenge_context']);
    expect(JSON.stringify(found)).not.toContain(token);
    expect(longValueKeys('')).toEqual([]);
  });
});


describe('shapeAround (structure around a key, values removed)', () => {
  it('keeps quotes, escaping and separators, replaces long tokens', () => {
    const token = 'T'.repeat(70);
    const shape = shapeAround(`{"x":"{\\"context_data\\":\\"${token}\\",\\"device_id\\":\\"ab\\"}"}`, 'context_data');

    expect(shape).toContain('context_data');
    expect(shape).toContain('<T>');
    expect(shape).not.toContain(token);
    expect(shapeAround('nothing', 'context_data')).toBe('');
  });
});


describe('shapeAround shows the structure behind a very long token', () => {
  it('keeps what follows a 1500 character token', () => {
    const token = 'Q'.repeat(1500);
    const shape = shapeAround(`(f4i (dkc 'context_data' 'device_id') (dkc '${token}' 'dev' (ls.get 'x')) after_marker)`, 'context_data', 200);

    expect(shape).toContain("(dkc '<T>' 'dev'");
    expect(shape).toContain('after_marker');
    expect(shape.length).toBeLessThanOrEqual(520);
  });
});


describe('screenTexts (readable sentences of a screen)', () => {
  it('keeps sentences with three words or more, once, no tokens or ids', () => {
    const raw = `(bk.text "Check your email" ) (x "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789") (y 'Enter the code we sent') (z "short") (a "Check your email")`;

    expect(screenTexts(raw)).toEqual(['Check your email', 'Enter the code we sent']);
    expect(screenTexts('')).toEqual([]);
  });
});


describe('captcha answers (accounts center)', () => {
  const answer = '{"x":"(fy2 \\\\\\"https:\\\\\\/\\\\\\/www.instagram.com\\\\\\/auth_platform\\\\\\/recaptcha\\\\\\/?apc=AbC123\\\\\\u00257Capas&b=2&c=3\\\\\\")"}';

  it('is classified as a captcha (not a checkpoint: it belongs to this sign in attempt of the app)', () => {
    expect(classifyLoginResponse(answer, 200, 'login')).toBe('captcha');
  });

  it('gives the decoded address (unicode escapes and any number of backslashes), instagram or facebook https only', () => {
    expect(extractCheckpointUrl(answer)).toBe('https://www.instagram.com/auth_platform/recaptcha/?apc=AbC123%7Capas&b=2&c=3');
    expect(extractCheckpointUrl('"https://evil.example/recaptcha/?x=1"')).toBe('');
    expect(extractCheckpointUrl('http://www.instagram.com/auth_platform/recaptcha/')).toBe('');
  });
});


describe('text captcha of the accounts center (anti_scripting.text_captcha)', () => {
  it('is the error "captcha" too, so the app shows the same clear message instead of "unknown"', () => {
    const answer = '{"x":"(com.bloks.www.ap.anti_scripting.text_captcha) (dkc \\"context_data\\" \\"show_close_button\\") (dkc \\"TOKEN|apas\\" false)"}';

    expect(classifyLoginResponse(answer, 200, 'login')).toBe('captcha');
    expect(classifyLoginResponse('{"a":"text_captcha"}', 200, 'login')).toBe('captcha');
  });
});
