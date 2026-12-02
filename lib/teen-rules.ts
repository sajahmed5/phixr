import { useEffect, useState } from 'react';

import { supabase } from '@/lib/supabase';

/**
 * Which per-country teen switches apply to me right now (20261202130000_country_teen_rules).
 * Empty for adults. The server enforces every one of these; the app only uses them to show
 * the right screens (no "People you might like" where suggestions are off, no location field
 * where teen posts carry none, and so on).
 */
export type TeenRules = {
  follow_invite_only?: boolean;
  no_suggestions?: boolean;
  dm_friends_only?: boolean;
  no_location?: boolean;
  public_teens_only?: boolean;
  needs_parent?: boolean;
  /** No behavioural monitoring of this under-18 (India). */
  no_tracking?: boolean;
  /** A parent must agree from their own Phixr account (India). */
  consent_account_only?: boolean;
};

// Per account: switching accounts never shows another account's switches.
let cached: { uid: string; at: number; rules: TeenRules } | null = null;
const FRESH_MS = 5 * 60 * 1000;

export async function getMyTeenRules(uid: string): Promise<TeenRules> {
  if (cached && cached.uid === uid && Date.now() - cached.at < FRESH_MS) return cached.rules;
  const { data, error } = await supabase.rpc('my_teen_rules');
  if (error) throw error;
  cached = { uid, at: Date.now(), rules: (data ?? {}) as TeenRules };
  return cached.rules;
}

/**
 * The switches for this screen; null until known. Only asks the server for under-18s
 * (adults get {}). If the server can't be reached, the strictest screens are shown.
 */
export function useMyTeenRules(uid: string | null | undefined, isMinor: boolean): TeenRules | null {
  const [rules, setRules] = useState<TeenRules | null>(
    !isMinor ? {} : cached && cached.uid === uid ? cached.rules : null,
  );
  useEffect(() => {
    if (!isMinor || !uid) return;
    let live = true;
    getMyTeenRules(uid)
      .then((r) => {
        if (live) setRules(r);
      })
      .catch(() => {
        if (live) setRules({ no_suggestions: true, no_location: true });
      });
    return () => {
      live = false;
    };
  }, [uid, isMinor]);
  return isMinor ? rules : {};
}
