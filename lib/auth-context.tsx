import { isAuthRetryableFetchError, type AuthError, type Session, type User } from '@supabase/supabase-js';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  drainBeforeSwitch,
  getAccountTokens,
  listAccounts,
  removeAccount,
  clearVault,
  saveAccountSlot,
  setAccountUnread,
  updateSlotTokens,
} from '@/lib/accounts';
import { recordDevicePresence } from '@/lib/device-id';
import { emailLooksConfirmed, type EmailCheck } from '@/lib/email-check';
import { sendResetForHandle, signInWithHandle } from '@/lib/handle-login';
import { parseLoginId } from '@/lib/login-id';
import { registerPushToken, unregisterPushToken } from '@/lib/notifications';
import { resetSettingsCache } from '@/lib/settings';
import { revokeSession, type SignOutScope } from '@/lib/sign-out';
import { getPrivate, removePrivate, setPrivate } from '@/lib/private-store';
import { clearSignedLinks } from '@/lib/media';
import { releaseSessionLocally, savedSession, supabase } from '@/lib/supabase';
import { ageBandFromDob } from '@/lib/validation';
import type { Profile, SignupIdentityMetadata } from '@/types';

/**
 * Drives root-layout routing:
 *   loading      — still resolving session or profile; show a splash
 *   needsCode    — password given, two-step code still to come; go to (auth)/code
 *   signedOut    — no session; go to (auth)
 *   needsProfile — signed in but no profiles row (abandoned signup); resume identity
 *   onboarding   — profile exists, but onboarding not finished; run onboarding
 *   ready        — profile + onboarding complete; go to (tabs)
 *
 * Note: email verification does NOT gate entry. A signed-in-but-unverified user
 * (possible when Supabase email confirmation is off) flows through these states
 * like anyone else; a VerifyEmailBanner nudges them to confirm. `emailVerified`
 * is exposed so UI can show that reminder.
 */
export type AuthStatus =
  'loading' | 'signedOut' | 'needsCode' | 'needsProfile' | 'onboarding' | 'ready';

type AuthResult = { error: AuthError | null };

type ProfileResolution =
  | { kind: 'have'; profile: Profile }
  | { kind: 'absent' } // authenticated, verified, but no profile row → needsProfile
  | { kind: 'code' } // two-step login is on and this session hasn't given its code
  | { kind: 'error' }; // transient (e.g. network) — retry, stay in loading

interface AuthContextValue {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  /** Whether the signed-in user's email is confirmed, by Phixr's own record (the server's
   *  email_checks), not Supabase's. False → show the verify banner. True until known. */
  emailVerified: boolean;
  /** Ask the server again whether the email is confirmed (after a link, or on return). */
  refreshEmailCheck: () => Promise<void>;
  profile: Profile | null;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  /** Throws when scope is 'global' and the server couldn't be reached (nothing changes). */
  signOut: (scope?: SignOutScope) => Promise<void>;
  /** Part 11: switch to another signed-in account (throws if its slot is stale). */
  switchAccount: (userId: string) => Promise<void>;
  /** Steps off the current account to sign up another, keeping it signed in on this device. */
  releaseForNewAccount: () => Promise<void>;
  signOutAll: () => Promise<void>;
  resendVerification: (email: string) => Promise<AuthResult>;
  sendPasswordReset: (email: string, redirectTo?: string) => Promise<AuthResult>;
  /** Force a re-fetch of the profile (e.g. after creating one in resume mode). */
  reload: () => void;
  /** Quietly fetch the profile again (points, mostly). Keeps what's there if it can't. */
  refreshProfile: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

/** The last profile seen, kept encrypted on the phone for opening with no signal. */
const profileKey = (userId: string) => `profile-cache:${userId}`;

/** Fetch the caller's profile, auto-creating it from signup metadata when possible. */
async function resolveProfile(user: User): Promise<ProfileResolution> {
  // Own-row read via get_my_profile(): the full row (DOB, settings, consent)
  // is own-only once the profiles column-privacy migration lands — other
  // profiles expose only their public columns.
  const { data, error } = await supabase.rpc('get_my_profile');
  if (error) return { kind: error.message === 'two_step_required' ? 'code' : 'error' };
  if (data && (data as Profile).id) return { kind: 'have', profile: data as Profile };

  // No profile yet. If the identity we captured at signup is on the auth user, create the
  // row now — this covers "verified but closed the app before the profile was written".
  const md = user.user_metadata as Partial<SignupIdentityMetadata> | undefined;
  if (md?.handle && md.display_name && md.date_of_birth) {
    const isPrivate = ageBandFromDob(new Date(md.date_of_birth)) === 'minor';
    const { data: created, error: insertError } = await supabase
      .from('profiles')
      .insert({
        id: user.id,
        handle: md.handle,
        display_name: md.display_name,
        date_of_birth: md.date_of_birth,
        is_private: isPrivate,
        ...(md.country ? { country: md.country, us_state: md.us_state ?? null } : {}),
        // Terms accepted at signup (carried in metadata) — persist so no re-prompt.
        terms_version: md.terms_version ?? null,
        terms_accepted_at: md.terms_accepted_at ?? null,
      })
      .select('id')
      .single();

    if (!insertError && created) {
      // Signup ads choice (8D): apply it now that the profile exists. Best
      // effort — 'unset' is treated as non-personalised, and Settings can set
      // it later. The server refuses 'personalised' for minors regardless.
      const { setAdsConsent } = await import('@/lib/ads');
      await setAdsConsent(md.ads_personalised === true ? 'personalised' : 'non_personalised')
        .catch(() => {});
      // Launch funnel (brief 10): the account is now fully created.
      const { trackFirst } = await import('@/lib/analytics');
      void trackFirst(user.id, 'signup_completed');
      const { data: mine } = await supabase.rpc('get_my_profile');
      if (mine && (mine as Profile).id) return { kind: 'have', profile: mine as Profile };
      return { kind: 'error' };
    }
    // Insert failed (most likely the handle was taken since signup) → fall through and let
    // the identity screen resume so the user can pick a new handle.
  }

  return { kind: 'absent' };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  // The user id we have a DEFINITIVE profile answer for (found or confirmed-absent). While
  // this doesn't match the current user, profile resolution is still pending — status must
  // report 'loading', never a terminal state. Without this, the frame between "session
  // resolved" and "profile fetch started" briefly looks like (verified, profile=null) and
  // mis-computes 'needsProfile', which makes the auth guard bounce deep links to signup and
  // then to the tabs index — losing the originally requested route.
  const [resolvedUserId, setResolvedUserId] = useState<string | null>(null);
  /** The user whose two-step code the server is asking for. */
  const [codeUserId, setCodeUserId] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const userId = session?.user?.id ?? null;
  // Phixr's own record of a confirmed email (20261202070000): Supabase lets everyone in and
  // treats every address as confirmed, so its email_confirmed_at can't say.
  const [emailCheck, setEmailCheck] = useState<EmailCheck | null>(null);
  const emailVerified = emailLooksConfirmed(session?.user, emailCheck);

  // Session bootstrap + live updates.
  useEffect(() => {
    let active = true;
    // No signal: the session can't be renewed, which is not the same as signed out. Opens
    // as whoever was signed in; it's renewed (or ended) when the connection is back.
    let known = false;
    const open = (s: Session | null) => {
      if (!active) return;
      known = true;
      setSession(s);
      setSessionLoading(false);
    };
    const slow = setTimeout(() => {
      if (!known) void savedSession().then((s) => s && !known && open(s));
    }, 3000);
    supabase.auth
      .getSession()
      .then(async ({ data, error }) => {
        if (data.session || !error || !isAuthRetryableFetchError(error)) open(data.session);
        else open(await savedSession());
      })
      .catch(async () => open(await savedSession()));
    const { data: sub } = supabase.auth.onAuthStateChange((event, nextSession) => {
      // Sent at start-up, and empty when there's no signal: the line above handles it.
      if (event === 'INITIAL_SESSION') return;
      known = true;
      // Signed picture links are per account: start afresh when the account changes.
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') clearSignedLinks();
      setSession(nextSession);
      setSessionLoading(false);
      // Part 11: the vault slot must always hold the LATEST token pair, or a
      // later switch-back would present a consumed refresh token.
      if ((event === 'TOKEN_REFRESHED' || event === 'MFA_CHALLENGE_VERIFIED') && nextSession) {
        void updateSlotTokens(nextSession);
      }
      if (event === 'MFA_CHALLENGE_VERIFIED') setReloadNonce((n) => n + 1);
    });
    return () => {
      active = false;
      clearTimeout(slow);
      sub.subscription.unsubscribe();
    };
  }, []);

  // Resolve (or create) the profile whenever we have a signed-in user. Email
  // verification is NOT required — an unverified session still gets a profile and
  // enters the app (RLS scopes everything to auth.uid() regardless).
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Re-resolve when the USER changes (sign-in, switch, email verified, metadata update) —
  // not on every TOKEN_REFRESHED, which hands back a new session object for the same
  // user roughly hourly and re-ran get_my_profile + record_device_presence each time.
  // Declared before the profile effect so it runs first on the same commit.
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const userKey = session
    ? `${session.user.id}|${session.user.email_confirmed_at ?? ''}|${session.user.updated_at ?? ''}`
    : null;
  const refreshEmailCheck = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    const { data, error } = await supabase.rpc('my_email_confirmed');
    if (error || sessionRef.current?.user.id !== s.user.id) return;
    setEmailCheck({ uid: s.user.id, email: s.user.email ?? '', ok: data === true });
  }, []);
  useEffect(() => {
    if (userKey) void refreshEmailCheck();
  }, [userKey, refreshEmailCheck]);

  useEffect(() => {
    const session = sessionRef.current;
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
    if (!userId || !session) {
      // Reset profile when the signed-in user goes away; status is signedOut here
      // regardless, so this only clears stale data — not a derived-state loop.
      setProfile(null);
      return;
    }

    let active = true;
    (async () => {
      const result = await resolveProfile(session.user);
      if (!active) return;
      if (result.kind === 'error') {
        // No signal: open with the profile as it last was, and keep trying quietly.
        const kept = await getPrivate<Profile>(profileKey(session.user.id)).catch(() => null);
        if (!active) return;
        if (kept) {
          setProfile((now) => (now?.id === kept.id ? now : kept));
          setResolvedUserId(session.user.id);
        }
        // Otherwise stay in loading and retry shortly rather than mis-routing to signup.
        retryTimer.current = setTimeout(() => setReloadNonce((n) => n + 1), kept ? 10_000 : 2500);
        return;
      }
      if (result.kind === 'code') {
        setCodeUserId(session.user.id);
        return;
      }
      setCodeUserId(null);
      setProfile(result.kind === 'have' ? result.profile : null);
      // Mark this user's profile as definitively resolved (found or absent).
      setResolvedUserId(session.user.id);
      if (result.kind === 'have') {
        void setPrivate(profileKey(session.user.id), result.profile).catch(() => {});
        // Part 11: vault this account (device-local only) + the moderator-only
        // device-presence signal. Both best-effort.
        const pr = result.profile as { handle: string; display_name: string; avatar_url: string | null; age_band: string };
        // The newest tokens: fetching the profile may itself have renewed them.
        const latest = (await supabase.auth.getSession()).data.session;
        void saveAccountSlot(latest?.user.id === session.user.id ? latest : session, {
          handle: pr.handle,
          display_name: pr.display_name,
          avatar_url: pr.avatar_url,
          age_band: pr.age_band,
        }).catch(() => {});
        void recordDevicePresence();
      }
    })();

    return () => {
      active = false;
    };
  }, [userId, userKey, reloadNonce]);

  const reload = useCallback(() => setReloadNonce((n) => n + 1), []);

  const refreshProfile = useCallback(() => {
    void supabase.rpc('get_my_profile').then(({ data, error }) => {
      const fresh = data as Profile | null;
      if (error || !fresh?.id) return;
      // The same object when nothing changed, and never another account's after a switch.
      setProfile((now) => (now?.id === fresh.id && JSON.stringify(now) !== JSON.stringify(fresh) ? fresh : now));
    });
  }, []);

  /** `email` may also be a username (with or without @): see lib/handle-login.ts. */
  const signIn = useCallback(async (email: string, password: string): Promise<AuthResult> => {
    const id = parseLoginId(email);
    if (id.kind === 'handle') return signInWithHandle(id.handle, password);
    const { error } = await supabase.auth.signInWithPassword({ email: id.email, password });
    return { error };
  }, []);

  /** Part 11: switch to another vaulted account without signing anything out. */
  const switchAccount = useCallback(async (targetUserId: string): Promise<void> => {
    const current = (await supabase.auth.getSession()).data.session;
    if (current?.user.id === targetUserId) return;
    const tokens = await getAccountTokens(targetUserId);
    if (!tokens) {
      await removeAccount(targetUserId);
      throw new Error('That account needs signing in again.');
    }
    // Drain per-account queues BEFORE the session changes — nothing queued
    // under one account may ever be written as another.
    await drainBeforeSwitch();
    // Snapshot the outgoing account's unread count for its switcher badge.
    if (current) {
      const { data: unread } = await supabase.rpc('unread_notification_count');
      if (typeof unread === 'number') await setAccountUnread(current.user.id, unread).catch(() => {});
      await updateSlotTokens(current).catch(() => {});
    }
    const { data, error } = await supabase.auth.setSession(tokens);
    // No connection says nothing about the tokens — keep the account and let them retry.
    if (error && isAuthRetryableFetchError(error)) {
      throw new Error('Couldn’t connect. Check your connection and try again.');
    }
    if (error || !data.session) {
      // Stale/consumed refresh token: the slot is dead — needs a fresh sign-in.
      await removeAccount(targetUserId);
      throw new Error('That account needs signing in again.');
    }
    // Per-account module caches must not survive the switch.
    resetSettingsCache();
    await updateSlotTokens(data.session).catch(() => {});
    // This device now also receives the new account's pushes.
    void registerPushToken().catch(() => {});
    void recordDevicePresence();
    setReloadNonce((n) => n + 1);
  }, []);

  /** Add account → create new: leave the current account in the vault, still signed in. */
  const releaseForNewAccount = useCallback(async (): Promise<void> => {
    const current = (await supabase.auth.getSession()).data.session;
    if (!current) return;
    await drainBeforeSwitch();
    await updateSlotTokens(current);
    // Not safely in the vault → don't let go of the only copy of its tokens.
    const kept = await getAccountTokens(current.user.id);
    if (kept?.refresh_token !== current.refresh_token) {
      throw new Error('This account couldn’t be kept signed in.');
    }
    await releaseSessionLocally();
    resetSettingsCache();
  }, []);

  const signOut = useCallback(async (scope: SignOutScope = 'local') => {
    const current = (await supabase.auth.getSession()).data.session;
    if (current && scope === 'global') {
      // Server first: never look signed out everywhere when the other devices aren't.
      if (!(await revokeSession(current.access_token, 'global'))) {
        throw new Error('Couldn’t sign out your other devices. Check your connection and try again.');
      }
      // Stop notifications reaching any of them too.
      await supabase.from('push_tokens').delete().eq('user_id', current.user.id);
    }
    // Drop this device's push token (needs the session to satisfy RLS).
    await unregisterPushToken().catch(() => {});
    if (current) {
      await removeAccount(current.user.id).catch(() => {});
      await removePrivate(profileKey(current.user.id)).catch(() => {});
    }
    // Part 11: with other accounts still vaulted, signing out of one switches
    // to the most recent other account instead of landing on the login screen.
    const rest = await listAccounts();
    const next = rest[0] ? await getAccountTokens(rest[0].user_id) : null;
    if (next) {
      await drainBeforeSwitch();
      const { data, error } = await supabase.auth.setSession(next);
      if (!error && data.session) {
        // Now on the next account: end the one just left, here only.
        if (current && scope === 'local') void revokeSession(current.access_token, 'local');
        resetSettingsCache();
        void registerPushToken().catch(() => {});
        setReloadNonce((n) => n + 1);
        return;
      }
      // No connection says nothing about the tokens — the login screen still offers it.
      if (!(error && isAuthRetryableFetchError(error))) {
        await removeAccount(rest[0].user_id).catch(() => {});
      }
    }
    await supabase.auth.signOut({ scope: 'local' });
    setProfile(null);
  }, []);

  /** Part 11: sign out of every vaulted account, on this device (each drops its push rows). */
  const signOutAll = useCallback(async () => {
    await unregisterPushToken().catch(() => {});
    const current = (await supabase.auth.getSession()).data.session;
    for (const a of await listAccounts()) {
      await removePrivate(profileKey(a.user_id)).catch(() => {});
      if (a.user_id === current?.user.id) continue;
      const tokens = await getAccountTokens(a.user_id);
      if (!tokens) continue;
      const { data, error } = await supabase.auth.setSession(tokens);
      if (!error && data.session) {
        await unregisterPushToken().catch(() => {});
        await revokeSession(data.session.access_token, 'local');
      }
    }
    if (current) await revokeSession(current.access_token, 'local');
    await clearVault().catch(() => {});
    await supabase.auth.signOut({ scope: 'local' });
    setProfile(null);
  }, []);

  const resendVerification = useCallback(async (email: string): Promise<AuthResult> => {
    // Supabase's sign-in link, worded as "confirm your email" in its template. Opening it
    // logs in from the email, which is what confirm_my_email() accepts.
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { shouldCreateUser: false },
    });
    return { error };
  }, []);

  const sendPasswordReset = useCallback(
    async (email: string, redirectTo?: string): Promise<AuthResult> => {
      const id = parseLoginId(email);
      if (id.kind === 'handle') return sendResetForHandle(id.handle, redirectTo);
      const { error } = await supabase.auth.resetPasswordForEmail(
        id.email,
        redirectTo ? { redirectTo } : undefined,
      );
      return { error };
    },
    [],
  );

  // Signed in but this user's profile isn't resolved yet → still loading, not a
  // terminal state. Covers the initial gap, the in-flight fetch, and user switches.
  const profilePending = !!userId && resolvedUserId !== userId;

  const status: AuthStatus = sessionLoading
    ? 'loading'
    : !session
      ? 'signedOut'
      : codeUserId === userId
        ? 'needsCode'
        : profilePending
          ? 'loading'
          : !profile
            ? 'needsProfile'
            : profile.onboarding_complete
              ? 'ready'
              : 'onboarding';

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      session,
      user: session?.user ?? null,
      emailVerified,
      refreshEmailCheck,
      profile,
      signIn,
      signOut,
      switchAccount,
      releaseForNewAccount,
      signOutAll,
      resendVerification,
      sendPasswordReset,
      reload,
      refreshProfile,
    }),
    [status, session, emailVerified, refreshEmailCheck, profile, signIn, signOut, switchAccount, releaseForNewAccount, signOutAll, resendVerification, sendPasswordReset, reload, refreshProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
