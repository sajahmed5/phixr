import { createClient, type Session } from '@supabase/supabase-js';
import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import 'react-native-url-polyfill/auto';

import { isSimulatingOffline, reportServerReached, SimulatedNetworkError } from '@/lib/connectivity';
import { secureStoreAdapter } from '@/lib/secure-store-adapter';
import type { AppExtra } from '@/types';

const extra = (Constants.expoConfig?.extra ?? {}) as AppExtra;
const { supabaseUrl, supabaseAnonKey } = extra;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Missing Supabase configuration. Set SUPABASE_URL and SUPABASE_ANON_KEY in your .env ' +
      'file (see .env.example) — they are read in app.config.ts and exposed via ' +
      'Constants.expoConfig.extra.',
  );
}

/**
 * Shared Supabase client.
 *
 * Native sessions persist in the OS secure store (Keychain / Keystore) via
 * `secureStoreAdapter` — never AsyncStorage. On web there is no SecureStore, so we leave
 * `storage` undefined and supabase-js falls back to localStorage. `detectSessionInUrl`
 * only matters on web (magic-link / reset redirects land back in the browser).
 */
/** Exposed for direct calls to Edge Functions (e.g. the media upload pipeline via XHR). */
export const SUPABASE_URL = supabaseUrl;
export const SUPABASE_ANON_KEY = supabaseAnonKey;

// Every response from Supabase (any status) tells lib/connectivity we're online, which
// un-sticks a NetInfo that wrongly reports "no connection".
// Development-only: while "simulate offline" is on, every Supabase request fails exactly
// like a dropped connection. Production builds pass straight through to fetch.
let keepServerSession = false;
const isLogout = (input: string | URL | Request) =>
  /\/auth\/v1\/logout(\?|$)/.test(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  );
const offlineAwareFetch: typeof fetch = (input, init) => {
  // releaseSessionLocally(): the server is never told, so the session stays valid.
  if (keepServerSession && isLogout(input)) {
    return Promise.resolve(new Response(null, { status: 204 }));
  }
  if (isSimulatingOffline()) return Promise.reject(new SimulatedNetworkError());
  return fetch(input, init).then((res) => {
    reportServerReached();
    return res;
  });
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: offlineAwareFetch },
  auth: {
    storage: Platform.OS === 'web' ? undefined : secureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: Platform.OS === 'web',
  },
});

/**
 * The session as last saved on this phone, even if its hour is up. With no signal it can't
 * be renewed, but that doesn't mean anyone signed out.
 */
export async function savedSession(): Promise<Session | null> {
  if (Platform.OS === 'web') return null;
  try {
    const key = (supabase.auth as unknown as { storageKey: string }).storageKey;
    const raw = await secureStoreAdapter.getItem(key);
    const s = raw ? (JSON.parse(raw) as Session) : null;
    return s?.user?.id && s.refresh_token ? s : null;
  } catch {
    return null;
  }
}

/**
 * Sign this client out WITHOUT ending the session on the server. Every signOut() scope,
 * 'local' included, revokes the session, which would kill the tokens held in the device
 * account vault (lib/accounts.ts). Only for moving between accounts on this device; a
 * real sign-out must use supabase.auth.signOut().
 */
export async function releaseSessionLocally(): Promise<void> {
  keepServerSession = true;
  try {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
  } finally {
    keepServerSession = false;
  }
}

/**
 * Refresh the access token only while the app is foregrounded. supabase-js recommends
 * pausing the refresh timer in the background to avoid unnecessary work and races.
 * Native only — on web the tab lifecycle handles this.
 */
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      supabase.auth.startAutoRefresh();
    } else {
      supabase.auth.stopAutoRefresh();
    }
  });
}
