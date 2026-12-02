import { splitMentions } from '@/lib/mentions';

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
