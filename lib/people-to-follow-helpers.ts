import type { SuggestedAccount } from '@/types';

/** "Done · show my feed (3)": how many of these people I now follow or asked to follow. */
export function countFollowed(accounts: Pick<SuggestedAccount, 'follow_status'>[]): number {
  return accounts.filter((a) => a.follow_status !== null).length;
}

/** Adds a new page, dropping anyone already in the list. */
export function appendPage<T extends { id: string }>(shown: T[], page: T[]): T[] {
  const known = new Set(shown.map((a) => a.id));
  return [...shown, ...page.filter((a) => !known.has(a.id))];
}
