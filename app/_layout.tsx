import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { useEffect, useRef } from 'react';
// Importing GestureHandlerRootView here (the root layout expo-router loads first) also
// registers react-native-gesture-handler's native side effects before any app code runs.
import { Platform, Pressable } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { CameraCoachMark } from '@/components/camera-coach-mark';
import { AppText } from '@/components/ui/app-text';
import { OfflineBanner } from '@/components/offline-banner';
import { BRAND } from '@/constants/config';
import { Colors } from '@/constants/theme';
import { ReportIssueProvider } from '@/components/report-issue';
import { UploadBanner } from '@/components/upload-banner';
import { TERMS_VERSION } from '@/constants/legal';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { analytics, track } from '@/lib/analytics';
import { useMyTeenRules } from '@/lib/teen-rules';
import { BRAND_FONT_ASSETS } from '@/lib/brand-font';
// Side-effect import: starts listening for incoming links at launch (password reset).
import '@/lib/incoming-link';
import { loadAutoplayPreference } from '@/lib/autoplay';
import { loadMutePreference } from '@/lib/mute-preference';
// Side-effect import: applies the light-by-default appearance before the first frame.
import { loadThemePreference } from '@/lib/theme-preference';
import { awardActiveDay } from '@/lib/points';
import { noteMyCountry, syncMyTimezone } from '@/lib/country';
import { AuthProvider, useAuth, type AuthStatus } from '@/lib/auth-context';
import { ConfirmEmailProvider } from '@/lib/confirm-email';
import { NotificationsProvider } from '@/lib/notifications-provider';
import { initSentry, Sentry } from '@/lib/sentry';
import { OutboxProvider } from '@/lib/outbox-provider';
import { UploadManagerProvider } from '@/lib/upload-manager';
import { isOpenOnWebWhileClosed, webAppClosed } from '@/lib/web-access';

// Initialise crash reporting as early as possible — before any component renders — so a
// crash during startup is still captured. No-ops when no DSN is configured.
initSentry();

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

SplashScreen.preventAutoHideAsync();

/**
 * Redirect based on auth status:
 *   signedOut    → (auth)/login  (but signup screens under (auth) are left alone)
 *   needsProfile → signup/identity  (resume an abandoned signup)
 *   onboarding   → (onboarding)/use (under-18s: (onboarding)/tags)
 *   ready        → (tabs)
 */

// Navigation chrome (stack headers, back arrows, screen backgrounds) in the app's own
// colours, so pushed screens match the tabs: no grey header band over a black screen in
// dark mode, and brand-orange back arrows instead of iOS blue.
// #107: headers and other navigation text in Phixr's font (Sora).
const NAV_FONTS = {
  regular: { fontFamily: 'Sora_400Regular', fontWeight: 'normal' as const },
  medium: { fontFamily: 'Sora_500Medium', fontWeight: 'normal' as const },
  bold: { fontFamily: 'Sora_600SemiBold', fontWeight: 'normal' as const },
  heavy: { fontFamily: 'Sora_800ExtraBold', fontWeight: 'normal' as const },
};
const NAV_THEME_LIGHT = {
  ...DefaultTheme,
  fonts: NAV_FONTS,
  colors: {
    ...DefaultTheme.colors,
    primary: BRAND.accent,
    background: Colors.light.background,
    card: Colors.light.background,
    text: Colors.light.text,
    border: Colors.light.border,
  },
};
const NAV_THEME_DARK = {
  ...DarkTheme,
  fonts: NAV_FONTS,
  colors: {
    ...DarkTheme.colors,
    primary: BRAND.accent,
    background: Colors.dark.background,
    card: Colors.dark.background,
    text: Colors.dark.text,
    border: Colors.dark.border,
  },
};

/**
 * "Cancel" in the top-left of sheet-style modal screens. iOS lets you swipe a sheet down,
 * but plenty of people don't know that; without a visible button these screens looked like
 * dead ends.
 */
function ModalCancel() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.back()}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel="Cancel"
      style={{ paddingHorizontal: 8 }}>
      <AppText style={{ color: BRAND.accent, fontSize: 17 }}>Cancel</AppText>
    </Pressable>
  );
}
const modalCancel = () => <ModalCancel />;
function ModalDone() {
  const router = useRouter();
  return (
    <Pressable
      onPress={() => router.back()}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel="Done"
      style={{ paddingHorizontal: 8 }}>
      <AppText style={{ color: BRAND.accent, fontSize: 17, fontWeight: '600' }}>Done</AppText>
    </Pressable>
  );
}
const modalDone = () => <ModalDone />;

// The "Connect to Phixr" consent page (Publishing API) is opened by outside apps on the
// web, often by someone who isn't signed in yet. Remember it across the login detour so
// they land back on it, with all its parameters, instead of on the feed.
const OAUTH_RETURN_KEY = 'phixr:oauth-return';
function rememberOAuthReturn() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    if (window.location.pathname.startsWith('/oauth/')) {
      window.sessionStorage.setItem(OAUTH_RETURN_KEY, window.location.pathname + window.location.search);
    }
  } catch {
    // storage blocked: they'll land on the feed and can start again from the app
  }
}
function takeOAuthReturn(): string | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const v = window.sessionStorage.getItem(OAUTH_RETURN_KEY);
    window.sessionStorage.removeItem(OAUTH_RETURN_KEY);
    return v && v.startsWith('/oauth/') ? v : null;
  } catch {
    return null;
  }
}

function useAuthGuard(status: AuthStatus, isMinor: boolean, awaitingParent: boolean) {
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (status === 'loading') return;

    const parts = segments as string[];
    // Before launch the web app is closed (lib/web-access.ts): everything except the
    // public pages shows "coming soon", signed in or not, and no other redirect applies.
    if (webAppClosed) {
      if (!isOpenOnWebWhileClosed(parts)) router.replace('/coming-soon');
      return;
    }
    // Mid password reset: the screen manages its own session (signed out until the
    // email link's recovery session starts), so never redirect away from it.
    if (parts[0] === 'reset-password') return;
    const inAuth = parts[0] === '(auth)';
    const inSignup = inAuth && parts[1] === 'signup';
    const inOnboarding = parts[0] === '(onboarding)';
    const signupStep = parts[2];

    // Pages anyone may read without an account: the legal documents (Google Play and the
    // App Store link to the privacy policy) and how to delete an account.
    const isPublic =
      (parts[0] === 'legal' && parts[1] !== 'accept') ||
      parts[0] === 'account-deletion' ||
      // A parent answering their child's request (no Phixr account needed).
      parts[0] === 'parent' ||
      // Email confirmation links land here signed out; the screen signs the person in.
      (parts[0] === 'auth' && parts[1] === 'confirm');

    if (status === 'signedOut') {
      if ((!inAuth || parts[1] === 'code') && !isPublic) {
        if (parts[0] === 'oauth') rememberOAuthReturn();
        router.replace('/(auth)/login');
      }
    } else if (status === 'needsCode') {
      if (!(inAuth && parts[1] === 'code')) router.replace('/(auth)/code');
    } else if (status === 'needsProfile') {
      if (!(inSignup && signupStep === 'identity')) router.replace('/(auth)/signup/identity');
    } else if (awaitingParent && (status === 'onboarding' || status === 'ready')) {
      // Where the law needs a parent to agree first, the account waits on one screen until
      // they do (the server also blocks posting, following and messaging meanwhile).
      if (parts[0] !== 'parent-join') router.replace('/parent-join');
    } else if (status === 'onboarding') {
      // Adults choose Personal or Business first; under-18s can't have a business account.
      if (!inOnboarding) router.replace(isMinor ? '/(onboarding)/tags' : '/(onboarding)/use');
    } else if (status === 'ready') {
      if (inAuth || inOnboarding) {
        const back = takeOAuthReturn();
        router.replace((back ?? '/(tabs)') as '/(tabs)');
      }
    }
    if (!awaitingParent && parts[0] === 'parent-join' && (status === 'onboarding' || status === 'ready')) {
      router.replace(status === 'ready' ? '/(tabs)' : isMinor ? '/(onboarding)/tags' : '/(onboarding)/use');
    }
  }, [status, segments, router, isMinor, awaitingParent]);
}

function RootNavigator() {
  const { status, user, profile } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const resettingPassword = (segments as string[])[0] === 'reset-password';
  useAuthGuard(status, profile?.age_band === 'minor', profile?.account_status === 'awaiting_parent');
  const tutorialShown = useRef(false);
  const termsShown = useRef(false);
  const countryShown = useRef<string | null>(null);
  const activeDayFired = useRef(false);

  // Award the once-per-day "active day" bonus the first time we reach a ready session
  // this launch. Server-capped to 1/day, so this is safe/idempotent.
  useEffect(() => {
    if (status === 'ready' && !activeDayFired.current && !webAppClosed) {
      activeDayFired.current = true;
      awardActiveDay();
    }
  }, [status]);

  // Terms re-acceptance gate (takes priority over the tutorial): if the accepted terms
  // version is behind the current one, require re-acceptance once. New signups accept the
  // current version at signup, so they are not prompted.
  useEffect(() => {
    // Not over the "choose a new password" screen; they show once it's done. Not while
    // an account waits for a parent either: they show once it's approved.
    if (resettingPassword || webAppClosed || profile?.account_status === 'awaiting_parent') return;
    if (status === 'ready' && profile && profile.terms_version !== TERMS_VERSION && !termsShown.current) {
      termsShown.current = true;
      router.push('/legal/accept');
      return;
    }
    // Joined before the country was part of signing up: asked once. (Undefined is a saved
    // profile from before it existed; the fresh one answers.)
    if (status === 'ready' && profile && profile.country === null && countryShown.current !== profile.id) {
      countryShown.current = profile.id;
      router.push('/country');
      return;
    }
    // First-run tutorial: once onboarded (and terms are current), show it exactly once.
    if (
      status === 'ready' &&
      profile &&
      profile.terms_version === TERMS_VERSION &&
      profile.country !== null &&
      !profile.tutorial_complete &&
      !tutorialShown.current
    ) {
      tutorialShown.current = true;
      router.push('/tutorial');
    }
  }, [status, profile, router, resettingPassword]);

  // Once a day, what the phone and the connection say about the country (lib/country.ts).
  const profileId = profile?.id;
  const hasCountry = !!profile?.country;
  const adult = profile?.age_band === 'adult';
  useEffect(() => {
    if (status !== 'ready' || !profileId || !hasCountry || webAppClosed || resettingPassword) return;
    let alive = true;
    void syncMyTimezone(profileId);
    void noteMyCountry(profileId, adult).then((ask) => {
      if (alive && ask) router.push({ pathname: '/country', params: { seen: ask } });
    });
    return () => {
      alive = false;
    };
  }, [status, profileId, hasCountry, adult, resettingPassword, router]);

  useEffect(() => {
    // Keep the splash up until we know where to send the user, so protected screens
    // never flash before the guard redirects.
    if (status !== 'loading') SplashScreen.hideAsync();
  }, [status]);

  // Load the persisted video and theme preferences so the first screens honour them.
  useEffect(() => {
    void loadMutePreference();
    void loadAutoplayPreference();
    void loadThemePreference();
  }, []);

  // Where a teen's country bans tracking children (India: DPDP s.9(3)), usage analytics
  // never start for them. So analytics waits until we know: signed out (no account yet),
  // an adult, or a teen whose switches have loaded.
  const isMinor = profile?.age_band === 'minor';
  const teenRules = useMyTeenRules(user?.id, isMinor);
  const noTracking = teenRules?.no_tracking === true;
  const analyticsDecided =
    status === 'signedOut' || (!!profile && (!isMinor || teenRules !== null));
  const analyticsStarted = useRef(false);
  useEffect(() => {
    if (!analyticsDecided) return;
    if (noTracking) {
      // Drops anything queued rather than sending it.
      void analytics.setOptOut(true, { discard: true });
      return;
    }
    if (analyticsStarted.current) return;
    analyticsStarted.current = true;
    // init() honours the person's own opt-out and no-ops with no key.
    void analytics.init().then((on) => {
      if (on) track('session_start');
    });
  }, [analyticsDecided, noTracking]);

  // Identify by user id ONLY once signed in (and never a no-tracking teen); also set the
  // Sentry user to just the id. Reset both on sign-out so identities never bleed across accounts.
  useEffect(() => {
    if (user?.id) {
      if (analyticsDecided && !noTracking) analytics.identify(user.id);
      Sentry.setUser({ id: user.id });
    } else if (status === 'signedOut') {
      analytics.reset();
      Sentry.setUser(null);
    }
  }, [user?.id, status, analyticsDecided, noTracking]);

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        animation: 'slide_from_right',
        // iOS labels the back button with the PREVIOUS screen's title, so it leaked raw
        // route names — "tabs" coming from (tabs), and a conversation id on the details
        // screen (#10, #15). A chevron with no label can't leak anything.
        headerBackButtonDisplayMode: 'minimal',
      }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="(onboarding)" />
      {/* Search is the Discover tab now; /search only forwards there. */}
      <Stack.Screen name="search" options={{ headerShown: false, animation: 'none' }} />
      {/* Messages left the tab bar for an icon top right on the main screens (3 December). */}
      <Stack.Screen name="messages/index" options={{ headerShown: true, title: 'Messages' }} />
      <Stack.Screen
        name="compose"
        options={{ presentation: 'modal', headerShown: true, title: 'New post', headerLeft: modalCancel }}
      />
      <Stack.Screen
        name="post/[id]/edit"
        options={{ presentation: 'modal', headerShown: true, title: 'Edit post', headerLeft: modalCancel }}
      />
      <Stack.Screen
        name="tutorial"
        options={{ presentation: 'fullScreenModal', headerShown: false, gestureEnabled: false }}
      />
      {/* A pushed card, NOT a fullScreenModal. iOS presents a modal route in its own
          container and then refuses to present the report sheet over it — the tap
          silently did nothing while long-press (no UI) worked. As a card the editor
          stays inside the navigator, so the app-wide button and sheet both reach it. */}
      <Stack.Screen
        name="edit"
        options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }}
      />
      <Stack.Screen name="trim" options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} />
      <Stack.Screen name="watch/[id]" options={{ headerShown: false, gestureEnabled: false, animation: 'fade' }} />
      <Stack.Screen name="points" options={{ headerShown: true, title: 'How points work' }} />
      <Stack.Screen name="legal/[doc]" options={{ headerShown: true }} />
      <Stack.Screen
        name="legal/accept"
        options={{ presentation: 'fullScreenModal', headerShown: false, gestureEnabled: false }}
      />
      <Stack.Screen name="country" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      <Stack.Screen name="reset-password" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen
        name="appeal"
        options={{ presentation: 'modal', headerShown: true, title: 'Appeal', headerLeft: modalCancel }}
      />
      <Stack.Screen
        name="add-account"
        options={{ presentation: 'modal', headerShown: true, title: 'Add account', headerLeft: modalCancel }}
      />
      {/* Report 143: opened from New post (itself a pop-up), the groups page came up with
          no header and a name box that couldn't be tapped. As pop-ups of their own, with a
          Done button, they work from New post and from Settings alike. */}
      <Stack.Screen
        name="settings/groups/index"
        options={{ presentation: 'modal', headerShown: true, title: 'Audience groups', headerLeft: modalDone }}
      />
      <Stack.Screen
        name="settings/groups/[id]"
        options={{ presentation: 'modal', headerShown: true, headerLeft: modalDone }}
      />
      <Stack.Screen name="business-tools" options={{ headerShown: true, title: 'Business tools' }} />
      <Stack.Screen name="drafts" options={{ headerShown: true, title: 'Drafts' }} />
      <Stack.Screen name="schedule" options={{ headerShown: true, title: 'Content calendar' }} />
      <Stack.Screen name="settings/creator-tools" options={{ headerShown: true }} />
      <Stack.Screen name="settings/sessions" options={{ headerShown: true, title: 'Devices & sessions' }} />
      <Stack.Screen name="settings/connected-apps" options={{ headerShown: true, title: 'Connected apps' }} />
      <Stack.Screen name="oauth/authorize" options={{ headerShown: true, title: 'Connect an app' }} />
      <Stack.Screen name="account-deletion" options={{ headerShown: true, title: 'Delete your account' }} />
      <Stack.Screen name="auth/confirm" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="recover" options={{ headerShown: true, title: 'Account recovery' }} />
      <Stack.Screen name="coming-soon" options={{ headerShown: false, gestureEnabled: false }} />
    </Stack>
  );
}

function RootLayout() {
  const colorScheme = useColorScheme();
  // #107: Sora is bundled with the app; wait for it (the splash stays up meanwhile)
  // so nothing draws in the system font first. If it ever fails, carry on anyway.
  const [fontsLoaded, fontError] = useFonts(BRAND_FONT_ASSETS);
  if (!fontsLoaded && !fontError) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider value={colorScheme === 'dark' ? NAV_THEME_DARK : NAV_THEME_LIGHT}>
          <AuthProvider>
            <ConfirmEmailProvider>
            <NotificationsProvider>
              <OutboxProvider>
                <UploadManagerProvider>
                  {/* Wraps the app so a report can screenshot the screen behind it. */}
                  <ReportIssueProvider>
                    <RootNavigator />
                    <UploadBanner />
                    <CameraCoachMark />
                    <OfflineBanner />
                  </ReportIssueProvider>
                </UploadManagerProvider>
              </OutboxProvider>
            </NotificationsProvider>
            </ConfirmEmailProvider>
          </AuthProvider>
          <StatusBar style="auto" />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

// Sentry.wrap adds an error boundary + touch/navigation breadcrumbs (all scrubbed by
// beforeBreadcrumb) around the whole app.
export default Sentry.wrap(RootLayout);
