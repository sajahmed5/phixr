import { formatCount, formatFull, initialsFor } from '@/lib/format';

describe('formatCount', () => {
  it('leaves small numbers alone', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
  });

  it('abbreviates thousands with one decimal below 100k', () => {
    expect(formatCount(1200)).toBe('1.2k');
    expect(formatCount(15_300)).toBe('15.3k');
    expect(formatCount(12_000)).toBe('12k');
  });

  it('drops the decimal from 100k upwards', () => {
    expect(formatCount(153_000)).toBe('153k');
  });

  it('abbreviates millions', () => {
    expect(formatCount(3_400_000)).toBe('3.4M');
  });
});

describe('formatFull', () => {
  it('groups digits exactly', () => {
    expect(formatFull(15_342)).toBe((15_342).toLocaleString());
  });
});

describe('initialsFor', () => {
  it('uses first and last name', () => {
    expect(initialsFor('Ada Lovelace')).toBe('AL');
  });

  it('falls back to the handle', () => {
    expect(initialsFor(null, '@ada')).toBe('A');
  });

  it('gives a placeholder when there is nothing to use', () => {
    expect(initialsFor('', null)).toBe('?');
  });
});
