import { Ionicons } from '@expo/vector-icons';
import { Stack, useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useState, useEffect } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BusinessCard } from '@/components/profile/business-card';
import { PostGrid } from '@/components/profile/post-grid';
import { ProfileHeader } from '@/components/profile/profile-header';
import { supabase } from '@/lib/supabase';
import { HighlightsRail, ProfileLinksRow } from '@/components/profile/showcase-sections';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ActionMenu } from '@/components/ui/action-menu';
import { Button } from '@/components/ui/button';
import { useTheme } from '@/hooks/use-theme';
import { confirm, notify } from '@/lib/confirm';
import { ACCOUNT_REPORT_REASONS, confirmReported } from '@/lib/reports';
import {
  blockUser,
  cancelFollowInvite,
  followUser,
  getProfileOverview,
  getProfilePosts,
  inviteToFollow,
  muteUser,
  reportUser,
  unblockUser,
  unfollowUser,
  unmuteUser,
  type GridPost,
  type ProfileOverview,
} from '@/lib/profile';

export default function PublicProfileScreen() {
  const { handle } = useLocalSearchParams<{ handle: string }>();
  const router = useRouter();
  const theme = useTheme();
  // #106: the header floats over the cover. The cover's own 44pt top row sits
  // level with the nav bar (Android's is 56pt, so it gets the extra 12).
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const topInset = insets.top + (Platform.OS === 'ios' ? 0 : 12);

  const [overview, setOverview] = useState<ProfileOverview | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  useEffect(() => {
    if (!overview?.id) return;
    void supabase
      .from('profiles')
      .select('category')
      .eq('id', overview.id)
      .maybeSingle()
      .then(({ data }) => setCategory((data as { category?: string | null } | null)?.category ?? null));
  }, [overview?.id]);
  const [posts, setPosts] = useState<GridPost[] | null>(null);
  const [gridStatus, setGridStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const load = useCallback(async () => {
    if (!handle) return;
    try {
      const ov = await getProfileOverview(handle);
      if (!ov) {
        setStatus('missing');
        return;
      }
      setOverview(ov);
      setStatus('ready');
      if (!ov.locked) {
        setGridStatus('loading');
        try {
          setPosts(await getProfilePosts(ov.id));
          setGridStatus('ready');
        } catch {
          setGridStatus('error');
        }
      }
    } catch {
      setStatus('error');
    }
  }, [handle]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function onFollowPress() {
    if (!overview || busy) return;
    setBusy(true);
    const wasFollowing = !!overview.follow_status;
    try {
      if (wasFollowing) await unfollowUser(overview.id);
      else await followUser(overview);
      await load();
    } catch (e) {
      // Without this the rejection was swallowed and the button simply did nothing —
      // which is exactly how a rejected follow insert looked to reporters (#8).
      notify(
        wasFollowing ? 'Couldn’t unfollow' : 'Couldn’t follow',
        e instanceof Error && e.message.startsWith('Adults')
          ? e.message
          : 'Something went wrong. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  // Under-18s can't be followed by adults, so they invite the adults they want instead.
  async function onInvitePress() {
    if (!overview || busy) return;
    setBusy(true);
    try {
      if (overview.invite_pending) {
        await cancelFollowInvite(overview.id);
      } else {
        const ok = await confirm(
          'Invite to follow you',
          `@${overview.handle} will be asked to follow you. If they accept, they’ll see your posts and stories. You can remove a follower or block them at any time.`,
          'Send invite',
        );
        if (!ok) return;
        await inviteToFollow(overview.id);
      }
      await load();
    } catch {
      notify('Couldn’t send the invite', 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  const doReport = (reason: string) => {
    if (!overview) return;
    reportUser(overview.id, reason)
      .then(() => confirmReported(reason, { kind: 'account', handle: overview.handle }))
      .catch(() => Alert.alert("Couldn't report", 'Please try again in a moment.'));
  };
  const blockFlow = async () => {
    if (!overview) return;
    const ok = await confirm(
      'Block account',
      `Block @${overview.handle}? They won't see your posts or be able to interact with you.`,
      'Block',
    );
    if (!ok) return;
    await blockUser(overview.id);
    router.back();
  };
  const unblockFlow = async () => {
    if (!overview) return;
    await unblockUser(overview.id);
    await load();
  };
  const toggleMute = async () => {
    if (!overview) return;
    if (overview.is_muting) await unmuteUser(overview.id);
    else await muteUser(overview.id);
    await load();
  };
  const openOverflow = () => setMenuOpen(true);

  if (status === 'loading') {
    return (
      <ThemedView style={styles.center}>
        <Stack.Screen options={{ headerShown: true, title: '' }} />
        <ActivityIndicator color={theme.textSecondary} />
      </ThemedView>
    );
  }
  if (status === 'missing' || status === 'error') {
    return (
      <ThemedView style={styles.center}>
        <Stack.Screen options={{ headerShown: true, title: '' }} />
        <ThemedText type="small" themeColor="textSecondary">
          {status === 'missing' ? 'This account doesn’t exist.' : 'Couldn’t load this profile.'}
        </ThemedText>
        <Button title="Go back" variant="secondary" onPress={() => router.back()} />
      </ThemedView>
    );
  }
  if (!overview) return null;

  const followLabel =
    overview.follow_status === 'accepted'
      ? 'Following'
      : overview.follow_status === 'pending'
        ? 'Requested'
        : overview.is_private
          ? 'Request'
          : 'Follow';

  const header = (
    <>
    <ProfileHeader
      category={category}
      profile={overview}
      topInset={topInset}
      action={
        overview.is_self ? (
          <Button
            title="Edit profile"
            variant="secondary"
            onPress={() => router.push('/profile/edit')}
          />
        ) : (
          <View style={styles.actionRow}>
            {overview.shielded ? null : (
              <Button
                title={followLabel}
                variant={overview.follow_status ? 'secondary' : 'primary'}
                onPress={onFollowPress}
                loading={busy}
                style={styles.followBtn}
              />
            )}
            {overview.can_invite ? (
              <Button
                title={overview.invite_pending ? 'Invite sent' : 'Invite to follow you'}
                variant="secondary"
                onPress={onInvitePress}
                loading={busy}
                style={styles.followBtn}
              />
            ) : null}
            <Pressable
              onPress={openOverflow}
              accessibilityLabel="More options"
              style={[styles.overflow, { borderColor: theme.border }]}>
              <Ionicons name="ellipsis-horizontal" size={20} color={theme.text} />
            </Pressable>
          </View>
        )
      }
    />
    <BusinessCard userId={overview.id} isSelf={overview.is_self} />
    <ProfileLinksRow userId={overview.id} />
    <HighlightsRail userId={overview.id} isOwner={false} />
    </>
  );

  return (
    <ThemedView style={styles.container}>
      <Stack.Screen
        options={{
          headerShown: true,
          headerTransparent: true,
          headerTintColor: '#fff',
          headerStyle: { backgroundColor: 'transparent' },
          title: '',
        }}
      />
      {focused ? <StatusBar style="light" /> : null}
      <PostGrid
        posts={posts}
        status={gridStatus}
        onRetry={load}
        header={header}
        locked={overview.locked}
        lockedNote={
          overview.shielded ? 'Only people they’ve accepted can see their posts.' : undefined
        }
        onPressPost={(p) => router.push(`/post/${p.id}`)}
      />

      <ActionMenu
        visible={menuOpen}
        title={`@${overview.handle}`}
        onClose={() => setMenuOpen(false)}
        options={
          overview.is_blocked
            ? [{ label: 'Unblock', onPress: unblockFlow }]
            : [
                ...(overview.can_share === false
                  ? []
                  : [
                      {
                        label: 'Share profile',
                        onPress: () => {
                          void import('@/lib/share').then(({ shareProfile }) =>
                            shareProfile(overview.handle, overview.display_name),
                          );
                        },
                      },
                    ]),
                { label: 'Report', onPress: () => setReportOpen(true) },
                { label: overview.is_muting ? 'Unmute' : 'Mute', onPress: toggleMute },
                { label: 'Block', destructive: true, onPress: blockFlow },
              ]
        }
      />
      <ActionMenu
        visible={reportOpen}
        title="Report this account"
        onClose={() => setReportOpen(false)}
        options={ACCOUNT_REPORT_REASONS.map((r) => ({
          label: r,
          onPress: () => doReport(r),
        }))}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  actionRow: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  followBtn: { flex: 1 },
  overflow: {
    width: 48,
    height: 48,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
