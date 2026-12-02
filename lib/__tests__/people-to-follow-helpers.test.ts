import { appendPage, countFollowed } from '../people-to-follow-helpers';

describe('appendPage', () => {
  it('adds the next page after what is already shown', () => {
    expect(appendPage([{ id: 'a' }, { id: 'b' }], [{ id: 'c' }]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });
  it('never shows the same person twice', () => {
    expect(appendPage([{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]).map((x) => x.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });
});

describe('countFollowed', () => {
  it('counts follows and follow requests, not the rest', () => {
    expect(countFollowed([{ follow_status: 'accepted' }, { follow_status: 'pending' }, { follow_status: null }])).toBe(2);
    expect(countFollowed([])).toBe(0);
  });
});
