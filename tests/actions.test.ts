import { classifyActionError, InstaActionError } from '../src/lib/errors';

describe('classifyActionError', () => {
  it('maps the cases the app stops on', () => {
    expect(classifyActionError({ status: 429, error: '' })).toBe('rate_limited');
    expect(classifyActionError(new Error('{"message":"Please wait a few minutes before you try again."}'))).toBe('rate_limited');
    expect(classifyActionError({ status: 400, error: '{"message":"feedback_required","spam":true}' })).toBe('feedback_required');
    expect(classifyActionError({ status: 400, error: '{"message":"challenge_required"}' })).toBe('challenge');
    expect(classifyActionError({ status: 403, error: '{"message":"login_required"}' })).toBe('login_required');
    expect(classifyActionError({ status: 401, error: '' })).toBe('login_required');
  });

  it('maps missing targets, network trouble and the rest', () => {
    expect(classifyActionError({ status: 404, error: '' })).toBe('not_found');
    expect(classifyActionError({ status: -1, error: 'timeout' })).toBe('network');
    expect(classifyActionError({ status: 503, error: '' })).toBe('network');
    expect(classifyActionError(new Error('something odd'))).toBe('unknown');
  });

  it('InstaActionError keeps its code and works with instanceof', () => {
    const e = new InstaActionError('rate_limited', 'x', 429);
    expect(e instanceof InstaActionError).toBe(true);
    expect(e.code).toBe('rate_limited');
  });
});
