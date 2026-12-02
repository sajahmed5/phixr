import { insertMention, mentionAtCursor, splitMentions } from '@/lib/mentions';

const handles = (t: string) => splitMentions(t).flatMap((p) => (p.handle ? [p.handle] : []));
const joined = (t: string) => splitMentions(t).map((p) => p.text).join('');

describe('splitMentions', () => {
  it('finds mentions at the start of a word', () => {
    expect(handles('@maz look at this, @Saj_A!')).toEqual(['maz', 'saj_a']);
    expect(handles('(@maz) and "@zee"')).toEqual(['maz', 'zee']);
  });

  it('leaves email addresses alone', () => {
    expect(handles('someone.name+tag@gmail.com')).toEqual([]);
    expect(handles('mail me at a_b@example.co.uk 😂')).toEqual([]);
  });

  it('needs 3 to 30 letters', () => {
    expect(handles('@ab @abc')).toEqual(['abc']);
    expect(handles(`@${'a'.repeat(31)}`)).toEqual([]);
  });

  it('keeps every character', () => {
    for (const t of ['hi @maz, see x@y.com', '@zee', 'no mentions', '', '@@maz']) {
      expect(joined(t)).toBe(t);
    }
  });
});

describe('mentionAtCursor', () => {
  const at = (t: string) => mentionAtCursor(t.replace('|', ''), t.indexOf('|'));

  it('finds the @word being typed, even a bare @', () => {
    expect(at('so good @to|')).toEqual({ start: 8, end: 11, query: 'to' });
    expect(at('@|')).toEqual({ start: 0, end: 1, query: '' });
    expect(at('hey (@ma|')).toEqual({ start: 5, end: 8, query: 'ma' });
  });

  it('covers the whole word when the cursor is in the middle of it', () => {
    expect(at('@ma|z rocks')).toEqual({ start: 0, end: 4, query: 'ma' });
  });

  it('is null outside a mention', () => {
    expect(at('hello|')).toBeNull();
    expect(at('@maz |')).toBeNull();
    expect(at('me@gma|')).toBeNull(); // an email address
    expect(at('x @@ma|')).toBeNull();
    expect(at('|')).toBeNull();
  });
});

describe('insertMention', () => {
  it('replaces the typed letters with @handle and a space', () => {
    const t = 'so good @to';
    expect(insertMention(t, mentionAtCursor(t, t.length)!, 'tomcooks')).toEqual({
      text: 'so good @tomcooks ',
      cursor: 18,
    });
  });

  it('keeps the rest of the text and doesn\'t double a space', () => {
    const t = 'hi @ma there';
    expect(insertMention(t, mentionAtCursor(t, 6)!, 'maz')).toEqual({ text: 'hi @maz there', cursor: 8 });
    const u = 'hi @mz!';
    expect(insertMention(u, mentionAtCursor(u, 6)!, 'maz')).toEqual({ text: 'hi @maz !', cursor: 8 });
  });
});
