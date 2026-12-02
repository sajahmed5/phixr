import { emailLooksConfirmed } from '../email-check';

const me = { id: 'u1', email: 'new@example.com' };

describe('emailLooksConfirmed', () => {
  it('does not nag before anything is known', () => {
    expect(emailLooksConfirmed(null, null)).toBe(true);
    expect(emailLooksConfirmed(me, null)).toBe(true);
    expect(emailLooksConfirmed(me, { uid: 'someone-else', email: 'x@example.com', ok: false })).toBe(true);
  });
  it('follows the server for the same person and address', () => {
    expect(emailLooksConfirmed(me, { uid: 'u1', email: 'new@example.com', ok: true })).toBe(true);
    expect(emailLooksConfirmed(me, { uid: 'u1', email: 'new@example.com', ok: false })).toBe(false);
  });
  it('treats a changed address as waiting until the server answers again', () => {
    expect(emailLooksConfirmed(me, { uid: 'u1', email: 'old@example.com', ok: false })).toBe(false);
    expect(emailLooksConfirmed(me, { uid: 'u1', email: 'old@example.com', ok: true })).toBe(false);
  });
});
