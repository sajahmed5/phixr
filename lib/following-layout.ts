import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';

import { analytics } from '@/lib/analytics';
import { supabase } from '@/lib/supabase';

/**
 * Following tab layout test (report #103, Saj 2026-11-29). Two layouts:
 *   - 'list'  — today's one-post-at-a-time feed
 *   - 'board' — a two-column mosaic; tap a tile to pop the post up
 * Server decides (get_following_layout): the person's own pick in Settings →
 * Display, else a stable split (platform setting following_board_share).
 *
 * Counts for comparing the two go to following_layout_daily as anonymous daily
 * totals (no user id), and only when "Share anonymous usage data" is on.
 */
export type FollowingLayout = 'list' | 'board';
export type LayoutSource = 'assigned' | 'chosen';
export type LayoutState = { layout: FollowingLayout; source: LayoutSource };

let current: LayoutState | null = null;
const listeners = new Set<(s: LayoutState) => void>();

function emit(s: LayoutState) {
  current = s;
  listeners.forEach((l) => l(s));
}

/** Last known layout (null until first fetched this session). */
export function cachedFollowingLayout(): LayoutState | null {
  return current;
}

export function subscribeFollowingLayout(fn: (s: LayoutState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function fetchFollowingLayout(): Promise<LayoutState> {
  const { data, error } = await supabase.rpc('get_following_layout');
  if (error) throw error;
  const d = (data ?? {}) as Partial<LayoutState>;
  const s: LayoutState = {
    layout: d.layout === 'board' ? 'board' : 'list',
    source: d.source === 'chosen' ? 'chosen' : 'assigned',
  };
  emit(s);
  return s;
}

/** Settings → Display. The pick sticks and overrides the split. */
export async function chooseFollowingLayout(layout: FollowingLayout): Promise<void> {
  const before = current;
  emit({ layout, source: 'chosen' });
  const { error } = await supabase.rpc('set_following_layout', { _layout: layout });
  if (error) {
    if (before) emit(before);
    throw error;
  }
}

// ---- anonymous comparison counts --------------------------------------------

type Counts = {
  tab_opens: number;
  post_opens: number;
  likes: number;
  comments: number;
  shares: number;
  seconds: number;
};
type Metric = Exclude<keyof Counts, 'seconds'>;

const pending = new Map<string, Counts>(); // `${layout}|${source}` → counts
const SEEN_KEY = 'phixr.following.layoutSeenDay';

function bucket(s: LayoutState): Counts {
  const key = `${s.layout}|${s.source}`;
  let c = pending.get(key);
  if (!c) {
    c = { tab_opens: 0, post_opens: 0, likes: 0, comments: 0, shares: 0, seconds: 0 };
    pending.set(key, c);
  }
  return c;
}

/** Count one thing that happened on the Following tab, under the layout shown. */
export function countFollowing(metric: Metric, s: LayoutState | null = current): void {
  if (!s || analytics.isOptedOut()) return;
  bucket(s)[metric] += 1;
}

export function addFollowingSeconds(seconds: number, s: LayoutState | null = current): void {
  if (!s || analytics.isOptedOut() || !(seconds > 0)) return;
  bucket(s).seconds += Math.min(Math.round(seconds), 3600);
}

/** Send what's been counted (on leaving the tab, or the app going to the background). */
export async function flushFollowingCounts(): Promise<void> {
  if (pending.size === 0) return;
  if (analytics.isOptedOut()) {
    pending.clear();
    return;
  }
  const batches = [...pending.entries()];
  pending.clear();
  const today = new Date().toISOString().slice(0, 10);
  let firstToday = false;
  try {
    firstToday = (await AsyncStorage.getItem(SEEN_KEY)) !== today;
    if (firstToday) await AsyncStorage.setItem(SEEN_KEY, today);
  } catch {
    // counting people is best-effort
  }
  for (const [key, c] of batches) {
    const [layout, source] = key.split('|');
    const people = firstToday && c.tab_opens > 0 ? 1 : 0;
    if (people) firstToday = false;
    await supabase
      .rpc('record_following_activity', {
        _layout: layout,
        _source: source,
        _people: people,
        _tab_opens: c.tab_opens,
        _post_opens: c.post_opens,
        _likes: c.likes,
        _comments: c.comments,
        _shares: c.shares,
        _seconds: c.seconds,
      })
      .then(
        () => undefined,
        () => undefined, // analytics never interrupts the app
      );
  }
}

AppState.addEventListener('change', (s) => {
  if (s === 'background') void flushFollowingCounts();
});
