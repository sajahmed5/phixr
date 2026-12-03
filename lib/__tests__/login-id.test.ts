import { parseLoginId, validateLoginId } from '../login-id';

describe('parseLoginId', () => {
  it('reads an email as an email', () => {
    expect(parseLoginId(' saj@example.com ')).toEqual({ kind: 'email', email: 'saj@example.com' });
  });

  it('reads anything else as a username, with or without @', () => {
    expect(parseLoginId('Saj')).toEqual({ kind: 'handle', handle: 'saj' });
    expect(parseLoginId('@phixr_teentest ')).toEqual({ kind: 'handle', handle: 'phixr_teentest' });
  });
});

describe('validateLoginId', () => {
  it('asks for something when empty', () => {
    expect(validateLoginId('  ')).toBe('Enter your email or username.');
  });

  it('accepts a good email or username', () => {
    expect(validateLoginId('saj@example.com')).toBeNull();
    expect(validateLoginId('@saj')).toBeNull();
  });

  it('refuses a broken email or an impossible username', () => {
    expect(validateLoginId('saj@nowhere')).toBe('Enter a valid email address.');
    expect(validateLoginId('ab')).toBe('Enter your email or username.');
    expect(validateLoginId('has space')).toBe('Enter your email or username.');
  });
});
