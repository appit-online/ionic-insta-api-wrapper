import { extractMaskedContactPoint, identifiersNear, twoFactorMarkers, bloksActionNames, describeResponse, classifyLoginResponse, extractCheckpointUrl, InstaLoginError } from '../src/lib/errors';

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


describe('twoFactorMarkers (names Instagram uses for the verification methods)', () => {
  it('lists identifier-like method words once, lower-case, no free text', () => {
    const raw = '{"a":"TOTP_AUTH_APP","b":"sms_code","c":"backup_codes","d":"sms_code","e":"Hello world 123456","f":"layout"}';
    expect(twoFactorMarkers(raw)).toEqual(['totp_auth_app', 'sms_code', 'backup_codes']);
    expect(twoFactorMarkers('')).toEqual([]);
  });
});


describe('identifiersNear (parameter names around an action)', () => {
  it('returns snake_case words near the needle, once, no values', () => {
    const raw = '{"x":"unrelated_far_word"' + ' '.repeat(2000) + '"send_code.async","server_params":{"masked_contact_point":"+49123","two_step_verification_context":"abc"}}';
    const found = identifiersNear(raw, 'send_code', 400);

    expect(found).toEqual(expect.arrayContaining(['server_params', 'masked_contact_point', 'two_step_verification_context']));
    expect(found).not.toContain('unrelated_far_word');
    expect(identifiersNear(raw, 'nothing_like_this')).toEqual([]);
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
