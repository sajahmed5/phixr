import { Ionicons } from '@expo/vector-icons';
import * as Application from 'expo-application';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { Children, Fragment, isValidElement, useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from 'react-native';

import { useReportIssue } from '@/components/report-issue';
import { ThemedText } from '@/components/themed-text';
import { ActionMenu } from '@/components/ui/action-menu';
import { ThemedView } from '@/components/themed-view';
import { BRAND, SUPPORT_EMAIL } from '@/constants/config';
import { countryName } from '@/constants/countries';
import { useTheme } from '@/hooks/use-theme';
import { getAdsConsent, setAdsConsent } from '@/lib/ads';
import { analytics } from '@/lib/analytics';
import {
  cachedFollowingLayout,
  chooseFollowingLayout,
  fetchFollowingLayout,
  subscribeFollowingLayout,
  type FollowingLayout,
  type LayoutState,
} from '@/lib/following-layout';
import { useAuth } from '@/lib/auth-context';
import { isBusinessProfile } from '@/lib/account-type';
import { getAutoplayPreference, setAutoplayPreference, type AutoplayPreference } from '@/lib/autoplay';
import { confirm, notify } from '@/lib/confirm';
import { useMyTeenRules } from '@/lib/teen-rules';
import { getMyParentApproval, getMyTeenApprovals, relationLabel, type MyParentApproval } from '@/lib/parent-approval';
import { askSignOutScope } from '@/lib/sign-out';
import { isSimulatingOffline, setSimulatedOffline } from '@/lib/connectivity';
import {
  getThemePreference,
  setThemePreference,
  type ThemePreference,
} from '@/lib/theme-preference';
import {
  countPostsMadePrivate,
  deleteAccount,
  getHideLikes,
  getNotificationPrefs,
  requestDataExport,
  setAllPostsVisibility,
  setFollowApproval,
  setHideLikes,
  setNotificationPrefs,
  setPrivacy,
  setSearchRadius,
  type NotificationPrefs,
  type PrefMode,
} from '@/lib/profile';

const RADII = [1, 5, 10, 25, 50];

export default function SettingsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { profile, reload, signOut, signOutAll, user } = useAuth();
  const isBusiness = isBusinessProfile(profile);
  const reportIssue = useReportIssue();

  const [isPrivate, setIsPrivate] = useState(profile?.is_private ?? false);
  const [simOffline, setSimOffline] = useState(isSimulatingOffline());
  // Posts that went private with the account, when it's made public again.
  const [bringBack, setBringBack] = useState(0);
  const [approveFollowers, setApproveFollowers] = useState(profile?.require_follow_approval ?? true);
  const [radius, setRadius] = useState(profile?.search_radius_miles ?? 5);
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [shareUsage, setShareUsage] = useState(!analytics.isOptedOut());
  const [busy, setBusy] = useState<string | null>(null);

  async function onSignOut() {
    const scope = await askSignOutScope(profile?.handle);
    if (!scope) return;
    await signOut(scope).catch((e: Error) => notify('Not signed out', e.message));
  }

  async function toggleUsage(v: boolean) {
    setShareUsage(v);
    // value ON = analytics enabled; OFF = opted out. Honoured before any event fires.
    await analytics.setOptOut(!v);
  }

  const [hideLikes, setHideLikesState] = useState(false);
  const [personalisedAds, setPersonalisedAds] = useState(false);
  async function togglePersonalisedAds(v: boolean) {
    setPersonalisedAds(v);
    try {
      await setAdsConsent(v ? 'personalised' : 'non_personalised');
    } catch {
      setPersonalisedAds(!v);
    }
  }
  async function toggleHideLikes(v: boolean) {
    setHideLikesState(v);
    try {
      await setHideLikes(v);
    } catch {
      setHideLikesState(!v);
    }
  }

  const loadPrefs = useCallback(async () => {
    setPrefs(await getNotificationPrefs().catch(() => null));
    setHideLikesState(await getHideLikes().catch(() => false));
    setPersonalisedAds((await getAdsConsent().catch(() => 'unset')) === 'personalised');
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount data-loader
    void loadPrefs();
  }, [loadPrefs]);

  // Where the country asks for it, a teen needs a parent to go public; parents see the teens
  // they've approved.
  const minor = profile?.age_band === 'minor';
  const teenRules = useMyTeenRules(user?.id, minor);
  const [parentInfo, setParentInfo] = useState<MyParentApproval | null>(null);
  const [teenApprovals, setTeenApprovals] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (minor) void getMyParentApproval().then(setParentInfo).catch(() => {});
      else void getMyTeenApprovals().then((a) => setTeenApprovals(a.length)).catch(() => {});
    }, [minor]),
  );
  const needsParent = !!parentInfo?.under_16 && parentInfo.status !== 'approved';

  async function togglePrivacy(v: boolean) {
    if (!v && minor) {
      if (needsParent) {
        router.push('/settings/parent-approval');
        return;
      }
      // Ofcom ICU F2.2: say what going public means before a teen turns the protection off.
      const ok = await confirm(
        'Make your account public?',
        teenRules?.public_teens_only
          ? 'Other under-18s will be able to see your posts, find you in search and send you follow requests. Adults still can’t see your posts unless you accept them as a follower. You can go back to private at any time.'
          : 'People who don’t follow you will be able to see your posts and send you follow requests. Adults still can’t message you. You can go back to private at any time.',
        'Make it public',
      );
      if (!ok) return;
    }
    setIsPrivate(v);
    try {
      // Going private turns "Everyone" posts into "Followers" on the server (and remembers
      // them); say how many. Going public offers to bring the remembered ones back.
      const before = v ? await countPostsMadePrivate().catch(() => 0) : 0;
      await setPrivacy(v);
      reload();
      const after = await countPostsMadePrivate().catch(() => 0);
      if (v) {
        const n = after - before;
        if (n > 0) {
          Alert.alert(
            'Your account is private',
            `${n === 1 ? 'Your public post is' : `Your ${n} public posts are`} now for followers only. If you go public again, you can make ${n === 1 ? 'it' : 'them'} public again.`,
          );
        }
      } else setBringBack(after);
    } catch {
      setIsPrivate(!v);
    }
  }
  async function toggleFollowApproval(v: boolean) {
    setApproveFollowers(v);
    try {
      await setFollowApproval(v);
      reload();
    } catch {
      setApproveFollowers(!v);
    }
  }
  async function changeRadius(m: number) {
    setRadius(m);
    try {
      await setSearchRadius(m);
      reload();
    } catch {
      /* keep optimistic */
    }
  }
  // Part 15: tri-state — 'on' | 'follows' (only from people I follow) | 'off'.
  async function setPrefMode(key: keyof NotificationPrefs, v: PrefMode) {
    if (!prefs) return;
    const next = { ...prefs, [key]: v };
    setPrefs(next);
    await setNotificationPrefs(next).catch(() => setPrefs(prefs));
  }

  async function onExport() {
    setBusy('export');
    try {
      // Server builds a JSON archive (profile, posts, comments, follows) + signed media
      // links and returns a short-lived signed download link.
      const { url, mediaCount } = await requestDataExport();
      const ok = await confirm(
        'Your export is ready',
        `A downloadable archive of your data${mediaCount ? ` and ${mediaCount} media files` : ''} has been prepared. The link is valid for 24 hours.`,
        'Download',
        false,
      );
      if (ok) void Linking.openURL(url);
    } catch {
      Alert.alert('Export failed', 'Could not export your data. Try again.');
    } finally {
      setBusy(null);
    }
  }

  async function confirmDelete() {
    // Two-step confirmation (works on web/PWA, where Alert.alert is a no-op).
    const first = await confirm(
      'Delete account',
      'This permanently erases your account, posts, and all data. This cannot be undone.',
      'Delete everything',
    );
    if (!first) return;
    const sure = await confirm(
      'Are you absolutely sure?',
      'There is no way to recover your account after this.',
      'Delete',
    );
    if (!sure) return;
    setBusy('delete');
    try {
      await deleteAccount();
    } catch (e) {
      // signs out → root guard routes to login
      const staff = e instanceof Error && e.message.startsWith('This account works');
      Alert.alert('Delete failed', staff ? e.message : 'Could not delete your account. Try again.');
      setBusy(null);
    }
  }

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Settings' }} />
      <ScrollView contentContainerStyle={styles.content}>
        {/* Login details first: these were buried under Account, and email couldn't be
            changed at all (reported 27 Nov). */}
        <Group title="Login details">
          <LinkRow
            icon="mail-outline"
            label="Email"
            sublabel={user?.new_email ? `${user?.email ?? ''} · change pending` : (user?.email ?? undefined)}
            onPress={() => router.push('/settings/email')}
          />
          <LinkRow
            icon="key-outline"
            label="Change password"
            onPress={() => router.push('/settings/password')}
          />
          {profile?.country ? (
            <LinkRow
              icon="earth-outline"
              label="Country"
              sublabel={countryName(profile.country)}
              onPress={() => router.push('/country')}
            />
          ) : null}
        </Group>

        <Group title="Discovery">
          <ThemedText type="small" themeColor="textSecondary" style={styles.rowPad}>
            Search radius
          </ThemedText>
          <View style={styles.radii}>
            {RADII.map((m) => (
              <Pressable
                key={m}
                onPress={() => changeRadius(m)}
                accessibilityRole="button"
                style={[
                  styles.radius,
                  {
                    borderColor: radius === m ? BRAND.accent : theme.border,
                    backgroundColor: radius === m ? BRAND.accent : 'transparent',
                  },
                ]}>
                <ThemedText
                  type="small"
                  style={{ color: radius === m ? BRAND.onAccent : theme.text, fontWeight: '600' }}>
                  {m} mi
                </ThemedText>
              </Pressable>
            ))}
          </View>
        </Group>

        <Group title="Display">
          <AppearanceRow />
          <FollowingLayoutRow />
          <AutoplayRow />
        </Group>

        {/* Privacy sits after Discovery and Display (report 142). */}
        <Group title="Privacy">
          <ToggleRow
            label="Private account"
            sublabel={
              needsParent
                ? 'Where you live, accounts at your age stay private unless a parent agrees.'
                : 'Only accepted followers can see your posts, old and new.'
            }
            value={isPrivate}
            onValueChange={togglePrivacy}
          />
          {parentInfo?.under_16 ? (
            <LinkRow
              icon="people-outline"
              label={parentInfo.status === 'approved' ? 'Parent approval' : 'Ask a parent to make it public'}
              sublabel={
                parentInfo.status === 'pending'
                  ? 'Waiting for your parent'
                  : parentInfo.status === 'approved'
                    ? `Allowed by ${parentInfo.parent_name ?? 'your parent'}${parentInfo.parent_relation ? ` (${relationLabel(parentInfo.parent_relation)})` : ''}`
                    : undefined
              }
              onPress={() => router.push('/settings/parent-approval')}
            />
          ) : null}
          {teenApprovals > 0 ? (
            <LinkRow
              icon="people-outline"
              label="Teen accounts you approved"
              onPress={() => router.push('/settings/teen-approvals')}
            />
          ) : null}
          {teenRules?.no_tracking ? null : (
            <ToggleRow
              label="Share anonymous usage data"
              sublabel="Helps improve Phixr. Never your identity, and never which posts you swipe."
              value={shareUsage}
              onValueChange={toggleUsage}
            />
          )}
          <ToggleRow
            label="Hide my likes"
            sublabel="Creators won't see your name in their likers lists or notifications. Your likes still count in totals."
            value={hideLikes}
            onValueChange={toggleHideLikes}
          />
          {profile?.age_band !== 'minor' ? (
            <ToggleRow
              label="Personalised ads"
              sublabel="Use your age group, area and interests to pick ads. Off means ads that aren't based on you. Recorded with a timestamp (UK GDPR)."
              value={personalisedAds}
              onValueChange={togglePersonalisedAds}
            />
          ) : null}
          <LinkRow
            icon="people-outline"
            label="Audience groups"
            onPress={() => router.push('/settings/groups')}
          />
          {/* Phrased as the positive ("accept automatically") rather than the stored
              column ("require approval"), so the switch reads the way people expect.
              A private account always approves, whatever this says. */}
          <ToggleRow
            label="Automatically accept followers"
            sublabel={
              isPrivate
                ? 'Turned off while your account is private — private accounts always approve new followers.'
                : 'Off means people have to send you a follow request instead.'
            }
            value={!isPrivate && !approveFollowers}
            disabled={isPrivate}
            onValueChange={(v) => toggleFollowApproval(!v)}
          />
        </Group>

        <Group title="Notifications">
          {prefs === null ? (
            <View style={styles.rowPad}>
              <ActivityIndicator color={theme.textSecondary} />
            </View>
          ) : (
            <>
              <TriRow label="Likes" value={prefs.likes} onChange={(v) => void setPrefMode('likes', v)} />
              <TriRow label="Comments & replies" value={prefs.comments} onChange={(v) => void setPrefMode('comments', v)} />
              <TriRow label="Comment reactions" value={prefs.reactions} onChange={(v) => void setPrefMode('reactions', v)} />
              <TriRow label="Mentions" value={prefs.mentions} onChange={(v) => void setPrefMode('mentions', v)} />
              <TriRow label="New followers" value={prefs.follows} onChange={(v) => void setPrefMode('follows', v)} />
              <TriRow label="Follow requests" value={prefs.requests} onChange={(v) => void setPrefMode('requests', v)} />
              <TriRow label="Messages" value={prefs.messages} onChange={(v) => void setPrefMode('messages', v)} />
              {isBusiness ? (
                <>
                  <TriRow label="Boosts & reach" value={prefs.reach} onChange={(v) => void setPrefMode('reach', v)} noFollows />
                  <TriRow label="Posting & collabs" value={prefs.posts} onChange={(v) => void setPrefMode('posts', v)} noFollows />
                  <TriRow label="Earnings, offers & team" value={prefs.business} onChange={(v) => void setPrefMode('business', v)} noFollows />
                  <TriRow
                    label="Weekly creator digest"
                    sublabel="A Monday summary of your week"
                    value={prefs.digest}
                    onChange={(v) => void setPrefMode('digest', v)}
                    noFollows
                  />
                </>
              ) : null}
            </>
          )}
        </Group>

        {__DEV__ ? (
          <Group title="Developer">
            <ToggleRow
              label="Simulate offline"
              sublabel="Development builds only. The app behaves as if the signal dropped: requests and uploads fail, and posts, messages and swipes wait to send."
              value={simOffline}
              onValueChange={(v) => {
                setSimulatedOffline(v);
                setSimOffline(v);
              }}
            />
          </Group>
        ) : null}

        <Group title="Help">
          <LinkRow
            icon="sparkles-outline"
            label="How points work"
            onPress={() => router.push('/points')}
          />
          <LinkRow
            icon="play-circle-outline"
            label="Replay tutorial"
            onPress={() => router.push('/tutorial')}
          />
          <LinkRow
            icon="shield-checkmark-outline"
            label="Community Guidelines"
            onPress={() => router.push('/legal/guidelines')}
          />
          <LinkRow
            icon="bug-outline"
            label="Report a problem"
            onPress={() => reportIssue.open('settings-help')}
          />
          <LinkRow
            icon="mail-outline"
            label="Contact support"
            onPress={() =>
              void Linking.openURL(
                `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Phixr support')}`,
              )
            }
          />
        </Group>

        <Group title="Safety">
          <LinkRow
            icon="ban-outline"
            label="Blocked & muted"
            onPress={() => router.push('/settings/blocked')}
          />
          <LinkRow
            icon="lock-closed-outline"
            label="Security & two-step login"
            onPress={() => router.push('/settings/security')}
          />
        </Group>

        <Group title="Your feed & time">
          <LinkRow
            icon="moon-outline"
            label="Wellbeing & quiet mode"
            onPress={() => router.push('/settings/wellbeing')}
          />
        </Group>

        <Group title="Account">
          {isBusiness ? (
            <LinkRow
              icon="grid-outline"
              label="Business tools"
              onPress={() => router.push('/business-tools')}
            />
          ) : null}
          <LinkRow
            icon={isBusiness ? 'construct-outline' : 'chatbubble-ellipses-outline'}
            label={isBusiness ? 'Profile tools' : 'Comment controls'}
            onPress={() => router.push('/settings/creator-tools')}
          />
          {profile?.age_band !== 'minor' ? (
            <LinkRow icon="checkmark-circle-outline" label="Get verified" onPress={() => router.push('/verify')} />
          ) : null}
          {profile?.age_band !== 'minor' ? (
            <LinkRow
              icon="briefcase-outline"
              label={isBusiness ? 'Business account' : 'Switch to a business account'}
              onPress={() => router.push('/settings/business')}
            />
          ) : null}
          {isBusiness ? (
            <LinkRow
              icon="ribbon-outline"
              label="Partnership requests"
              onPress={() => router.push('/settings/partnerships')}
            />
          ) : null}
          {isBusiness ? (
            <LinkRow
              icon="link-outline"
              label="Connected apps"
              onPress={() => router.push('/settings/connected-apps')}
            />
          ) : null}
          {isBusiness && profile?.age_band !== 'minor' ? (
            <LinkRow
              icon="cash-outline"
              label="Earnings"
              onPress={() => router.push('/settings/earnings')}
            />
          ) : null}
          <LinkRow
            icon="phone-portrait-outline"
            label="Devices & sessions"
            onPress={() => router.push('/settings/sessions')}
          />
          <LinkRow
            icon="download-outline"
            label="Export my data"
            onPress={onExport}
            busy={busy === 'export'}
          />
          <LinkRow icon="log-out-outline" label="Sign out" onPress={() => void onSignOut()} />
          <LinkRow
            icon="log-out-outline"
            label="Sign out of all accounts"
            onPress={() => void signOutAll()}
          />
          <LinkRow
            icon="trash-outline"
            label="Delete account"
            destructive
            onPress={confirmDelete}
            busy={busy === 'delete'}
          />
        </Group>

        <Group title="Legal">
          <LinkRow
            icon="document-text-outline"
            label="Terms of Service"
            onPress={() => router.push('/legal/terms')}
          />
          <LinkRow
            icon="lock-closed-outline"
            label="Privacy Policy"
            onPress={() => router.push('/legal/privacy')}
          />
          <LinkRow
            icon="megaphone-outline"
            label="Advertising policy"
            onPress={() => router.push('/legal/ads')}
          />
          <LinkRow
            icon="shield-checkmark-outline"
            label="Online safety"
            onPress={() => router.push('/legal/safety')}
          />
          <LinkRow
            icon="library-outline"
            label="All legal documents"
            onPress={() => router.push('/legal')}
          />
        </Group>

        <ThemedText type="small" themeColor="textSecondary" style={styles.version}>
          Phixr {Application.nativeApplicationVersion ?? '1.0.0'} ({Application.nativeBuildVersion ?? '—'})
        </ThemedText>
      </ScrollView>
      <ActionMenu
        visible={bringBack > 0}
        title={`${bringBack === 1 ? '1 post was' : `${bringBack} posts were`} made private with your account. Make ${bringBack === 1 ? 'it' : 'them'} public again?`}
        onClose={() => setBringBack(0)}
        options={[
          {
            label: bringBack === 1 ? 'Make it public' : 'Make them public',
            onPress: async () => {
              try {
                const n = await setAllPostsVisibility('public');
                Alert.alert('Done', `${n} post${n === 1 ? ' is' : 's are'} public again.`);
              } catch {
                Alert.alert('Something went wrong', 'Could not update your posts. Try again.');
              }
            },
          },
          { label: bringBack === 1 ? 'Keep it private' : 'Keep them private', onPress: () => {} },
        ]}
      />
      {reportIssue.activeOpener === 'settings-help' ? reportIssue.renderSheet('settings-help') : null}
    </ThemedView>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.group}>
      <ThemedText type="smallBold" themeColor="textSecondary" style={styles.groupTitle}>
        {title.toUpperCase()}
      </ThemedText>
      <View style={[styles.card, { borderColor: theme.border }]}>
        {flattenRows(children).map((child, i) => (
          <View key={i}>
            {i > 0 ? <View style={[styles.divider, { backgroundColor: theme.border }]} /> : null}
            {child}
          </View>
        ))}
      </View>
    </View>
  );
}

/** The rows inside a group, with fragments and conditionally-hidden rows flattened out,
 *  so each visible row gets a divider above it. */
function flattenRows(children: React.ReactNode): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  Children.forEach(children, (child) => {
    if (child == null || typeof child === 'boolean') return;
    if (isValidElement(child) && child.type === Fragment) {
      out.push(...flattenRows((child.props as { children?: React.ReactNode }).children));
    } else {
      out.push(child);
    }
  });
  return out;
}

// Light (the default) / Dark / Match system, same chips as the notification rows.
function AppearanceRow() {
  const theme = useTheme();
  const [pref, setPref] = useState<ThemePreference>(getThemePreference());
  const options: { v: ThemePreference; title: string }[] = [
    { v: 'light', title: 'Light' },
    { v: 'dark', title: 'Dark' },
    { v: 'system', title: 'System' },
  ];
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="default">Appearance</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          System follows your phone&apos;s light or dark setting.
        </ThemedText>
      </View>
      <View style={styles.triChips}>
        {options.map((o) => (
          <Pressable
            key={o.v}
            accessibilityRole="button"
            accessibilityLabel={`Appearance: ${o.title}`}
            accessibilityState={{ selected: pref === o.v }}
            onPress={() => {
              setPref(o.v);
              setThemePreference(o.v);
            }}
            style={[
              styles.triChip,
              { borderColor: pref === o.v ? BRAND.accent : theme.border },
              pref === o.v ? styles.triChipOn : null,
            ]}>
            <ThemedText type="small">{o.title}</ThemedText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

// #103: Following tab layout — List (one post at a time) or Board (mosaic).
function FollowingLayoutRow() {
  const theme = useTheme();
  const [state, setState] = useState<LayoutState | null>(cachedFollowingLayout);
  useEffect(() => subscribeFollowingLayout(setState), []);
  useEffect(() => {
    void fetchFollowingLayout().catch(() => {});
  }, []);
  const options: { v: FollowingLayout; title: string }[] = [
    { v: 'list', title: 'List' },
    { v: 'board', title: 'Board' },
  ];
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="default">Following layout</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          List shows one post at a time. Board shows posts as tiles; tap one to open it.
        </ThemedText>
      </View>
      <View style={styles.triChips}>
        {options.map((o) => {
          const on = state?.layout === o.v;
          return (
            <Pressable
              key={o.v}
              accessibilityRole="button"
              accessibilityLabel={`Following layout: ${o.title}`}
              accessibilityState={{ selected: on }}
              disabled={!state}
              onPress={() => {
                chooseFollowingLayout(o.v).catch(() =>
                  notify('Couldn’t change the layout', 'Try again in a moment.'),
                );
              }}
              style={[
                styles.triChip,
                { borderColor: on ? BRAND.accent : theme.border },
                on ? styles.triChipOn : null,
              ]}>
              <ThemedText type="small">{o.title}</ThemedText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// Muted videos on the Following Board.
function AutoplayRow() {
  const theme = useTheme();
  const [pref, setPref] = useState<AutoplayPreference>(getAutoplayPreference());
  const options: { v: AutoplayPreference; title: string }[] = [
    { v: 'always', title: 'Always' },
    { v: 'wifi', title: 'Wi-Fi' },
    { v: 'never', title: 'Never' },
  ];
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="default">Board videos</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Play on mute in their tiles. Always uses mobile data too.
        </ThemedText>
      </View>
      <View style={styles.triChips}>
        {options.map((o) => (
          <Pressable
            key={o.v}
            accessibilityRole="button"
            accessibilityLabel={`Board videos: ${o.title}`}
            accessibilityState={{ selected: pref === o.v }}
            onPress={() => {
              setPref(o.v);
              setAutoplayPreference(o.v);
            }}
            style={[
              styles.triChip,
              { borderColor: pref === o.v ? BRAND.accent : theme.border },
              pref === o.v ? styles.triChipOn : null,
            ]}>
            <ThemedText type="small">{o.title}</ThemedText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

// Part 15: On / People I follow / Off, as one-handed chips.
function TriRow({
  label,
  sublabel,
  value,
  onChange,
  noFollows,
}: {
  label: string;
  sublabel?: string;
  value: PrefMode;
  onChange: (v: PrefMode) => void;
  /** Types with no actor (digests, reach) — just On/Off. */
  noFollows?: boolean;
}) {
  const theme = useTheme();
  const options: { v: PrefMode; title: string }[] = noFollows
    ? [
        { v: 'on', title: 'On' },
        { v: 'off', title: 'Off' },
      ]
    : [
        { v: 'on', title: 'On' },
        { v: 'follows', title: 'Follows' },
        { v: 'off', title: 'Off' },
      ];
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <ThemedText type="default">{label}</ThemedText>
        {sublabel ? (
          <ThemedText type="small" themeColor="textSecondary">
            {sublabel}
          </ThemedText>
        ) : null}
      </View>
      <View style={styles.triChips}>
        {options.map((o) => (
          <Pressable
            key={o.v}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${o.title === 'Follows' ? 'only from people I follow' : o.title}`}
            accessibilityState={{ selected: value === o.v }}
            onPress={() => onChange(o.v)}
            style={[
              styles.triChip,
              { borderColor: value === o.v ? BRAND.accent : theme.border },
              value === o.v ? styles.triChipOn : null,
            ]}>
            <ThemedText type="small">{o.title}</ThemedText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function ToggleRow({
  label,
  sublabel,
  value,
  onValueChange,
  disabled,
}: {
  label: string;
  sublabel?: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={[styles.row, disabled ? { opacity: 0.5 } : null]}>
      <View style={styles.rowText}>
        <ThemedText type="default">{label}</ThemedText>
        {sublabel ? (
          <ThemedText type="small" themeColor="textSecondary">
            {sublabel}
          </ThemedText>
        ) : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: BRAND.accent }}
      />
    </View>
  );
}

function LinkRow({
  icon,
  label,
  sublabel,
  onPress,
  destructive,
  busy,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  /** Secondary line under the label (e.g. the current login email). */
  sublabel?: string;
  onPress: () => void;
  destructive?: boolean;
  busy?: boolean;
}) {
  const theme = useTheme();
  const color = destructive ? theme.danger : theme.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
      <Ionicons name={icon} size={20} color={color} />
      {sublabel ? (
        <View style={styles.linkLabel}>
          <ThemedText type="default" style={{ color }}>
            {label}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {sublabel}
          </ThemedText>
        </View>
      ) : (
        <ThemedText type="default" style={[styles.linkLabel, { color }]}>
          {label}
        </ThemedText>
      )}
      {busy ? (
        <ActivityIndicator color={theme.textSecondary} />
      ) : (
        <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 16, gap: 22 },
  group: { gap: 8 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 14 },
  groupTitle: { paddingHorizontal: 4, letterSpacing: 0.5 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  rowPad: { padding: 14 },
  rowText: { flex: 1, gap: 2 },
  triChips: { flexDirection: 'row', gap: 6 },
  triChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  triChipOn: { backgroundColor: 'rgba(255, 122, 24, 0.12)' },
  pressed: { opacity: 0.6 },
  linkLabel: { flex: 1 },
  radii: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14, paddingTop: 0 },
  radius: { borderWidth: 1, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  version: { textAlign: 'center', paddingVertical: 8 },
});
