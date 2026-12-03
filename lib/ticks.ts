import { useCallback, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { supabase } from '@/lib/supabase';

/**
 * The orange tick: which accounts are an approved company or a verified person
 * (docs/business-verification-plan.md). Names appear in dozens of lists, so rather than
 * every list's query carrying it, names on screen ask here by handle; asks made together
 * go in one request and answers are kept for a couple of minutes.
 */

export type TickKind = 'company' | 'person';

const FRESH_MS = 2 * 60_000;
const BATCH_MS = 60;
const MAX_BATCH = 100;

const cache = new Map<string, { kind: TickKind | null; at: number }>();
const listeners = new Map<string, Set<() => void>>();
const waiting = new Set<string>();
const inFlight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function ask(handle: string) {
  const known = cache.get(handle);
  if (known && Date.now() - known.at < FRESH_MS) return;
  if (inFlight.has(handle)) return;
  waiting.add(handle);
  timer ??= setTimeout(send, BATCH_MS);
}

function send() {
  timer = null;
  const batch = [...waiting].slice(0, MAX_BATCH);
  batch.forEach((h) => {
    waiting.delete(h);
    inFlight.add(h);
  });
  if (waiting.size > 0) timer = setTimeout(send, BATCH_MS);
  void load(batch);
}

async function load(batch: string[]) {
  try {
    const { data, error } = await supabase.rpc('account_ticks', { _handles: batch });
    // Offline or refused: show what we had, and ask again next time the name appears.
    if (error) return;
    const ticks = (data ?? {}) as Record<string, TickKind>;
    const at = Date.now();
    for (const h of batch) {
      const kind = ticks[h] ?? null;
      const changed = (cache.get(h)?.kind ?? null) !== kind;
      cache.set(h, { kind, at });
      if (changed) listeners.get(h)?.forEach((fn) => fn());
    }
  } catch {
    // As above.
  } finally {
    batch.forEach((h) => inFlight.delete(h));
  }
}

/**
 * Check an account's tick again now, even if we asked recently — e.g. your own, each time
 * your profile opens, so a tick just given (or taken away) shows without restarting.
 * What's on screen stays until the answer comes back, so nothing flickers.
 */
export function recheckTick(handle: string | null | undefined) {
  if (!handle) return;
  const known = cache.get(handle);
  if (known) known.at = 0;
  ask(handle);
}

// Names stay on screen while the app is in the background, and a tick is only asked for
// when a name appears. So on coming back, ask again for any on screen that are out of date.
AppState.addEventListener('change', (s) => {
  if (s !== 'active') return;
  for (const handle of listeners.keys()) ask(handle);
});

/** The tick for an account, or null (also while it's being looked up). */
export function useTick(handle: string | null | undefined): TickKind | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!handle) return () => {};
      const set = listeners.get(handle) ?? new Set();
      listeners.set(handle, set);
      set.add(onChange);
      ask(handle);
      return () => {
        set.delete(onChange);
        if (set.size === 0) listeners.delete(handle);
      };
    },
    [handle],
  );
  const read = () => (handle ? (cache.get(handle)?.kind ?? null) : null);
  return useSyncExternalStore(subscribe, read, read);
}

/** What tapping the tick says. */
export const TICK_EXPLAINED: Record<TickKind, { title: string; body: string }> = {
  company: {
    title: 'Approved company',
    body: 'Phixr checked that this company is real. It isn’t a rating or a recommendation.',
  },
  person: {
    title: 'Verified person',
    body: 'Phixr checked that this is really them. It isn’t a rating or a recommendation.',
  },
};
