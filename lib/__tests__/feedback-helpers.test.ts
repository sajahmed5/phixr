import { asError } from '../as-error';
import { screenshotKey, worthRetrying } from '../feedback-helpers';

describe('screenshotKey', () => {
  it('gives two screenshots taken at the same moment different names', () => {
    const a = screenshotKey('u1', 0, true, 1000);
    const b = screenshotKey('u1', 1, true, 1000);
    expect(a).not.toBe(b);
  });
  it('keeps the file in the reporter\'s own folder with the right ending', () => {
    expect(screenshotKey('u1', 0, true, 1000)).toMatch(/^u1\/1000-0-[a-z0-9]+\.png$/);
    expect(screenshotKey('u1', 2, false, 1000)).toMatch(/^u1\/1000-2-[a-z0-9]+\.jpg$/);
  });
});

describe('worthRetrying', () => {
  it('tries again after a timeout or a busy server', () => {
    expect(worthRetrying({ status: 504, message: 'Gateway Timeout' })).toBe(true);
    expect(worthRetrying({ statusCode: '503' })).toBe(true);
    expect(worthRetrying({ message: 'Network request failed' })).toBe(true);
  });
  it('does not retry a refusal', () => {
    expect(worthRetrying({ statusCode: '409', message: 'The resource already exists' })).toBe(false);
    expect(worthRetrying({ status: 403, message: 'new row violates row-level security policy' })).toBe(false);
  });
});

describe('asError', () => {
  it('keeps a real error as it is', () => {
    const e = new Error('x');
    expect(asError(e, 'fallback')).toBe(e);
  });
  it('turns a plain object into an error with its message, or the fallback when empty', () => {
    expect(asError({ message: 'channel failed' }, 'fallback').message).toBe('channel failed');
    expect(asError({ message: '' }, 'Push setup failed').message).toBe('Push setup failed');
    expect(asError(null, 'Push setup failed').message).toBe('Push setup failed');
  });
});
