import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { InlineTick } from '@/components/ui/tick';
import { useTheme } from '@/hooks/use-theme';
import { respondTeamInvite } from '@/lib/business';
import { getNotifications, type InboxNotification } from '@/lib/notifications';
import { supabase } from '@/lib/supabase';
import { mediaSource, signMediaPaths } from '@/lib/media';
import { useNotifications } from '@/lib/notifications-provider';
import { formatRelative } from '@/lib/relative-time';
import { useRefresh } from '@/lib/use-refresh';

export default function NotificationsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { clearAll } = useNotifications();
  const [rows, setRows] = useState<InboxNotification[] | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    try {
      const list = await getNotifications();
      // sign post thumbnails (private media bucket)
      const signed = await signMediaPaths(
        list.map((n) => n.post_thumbnail).filter(Boolean) as string[],
      );
      setRows(
        list.map((n) => ({
          ...n,
          post_thumbnail: n.post_thumbnail
            ? (signed.get(n.post_thumbnail) ?? n.post_thumbnail)
            : null,
        })),
      );
    } catch {
      setError(true);
    }
  }, []);

  const refresh = useRefresh(load);

  // Load + mark everything read when the inbox opens (badge clears on read).
  // clearAll already refreshes the unread badge itself — no second refresh call.
  useFocusEffect(
    useCallback(() => {
      void load();
      void clearAll();
    }, [load, clearAll]),
  );

  function open(n: InboxNotification) {
    if (n.type === 'follow_request') return router.push('/profile/requests');
    if (n.type === 'parent_request' && typeof n.payload.approval_id === 'string')
      return router.push(`/parent-request/${n.payload.approval_id}`);
    if (n.type === 'parent_update')
      return router.push(n.payload.purpose === 'join' ? '/(tabs)' : '/settings/parent-approval');
    if (n.type === 'follow_invite' && n.actor_handle) {
      // An under-18 asked this adult to follow them (adults can't ask to follow under-18s).
      const handle = n.actor_handle;
      const answer = (accept: boolean) => {
        void (async () => {
          try {
            const { getProfileOverview, respondToFollowInvite } = await import('@/lib/profile');
            const who = await getProfileOverview(handle);
            const done = who ? await respondToFollowInvite(who.id, accept) : false;
            if (!done) Alert.alert('Invite no longer open', `@${handle} has taken this invite back.`);
            else if (accept) Alert.alert('Done', `You now follow @${handle}.`);
            await load();
          } catch {
            Alert.alert('Something went wrong', 'Please try again.');
          }
        })();
      };
      Alert.alert(
        `@${handle} invited you to follow them`,
        'If you accept, you’ll see their posts and stories. They can remove you at any time.',
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Decline', style: 'destructive', onPress: () => answer(false) },
          { text: 'Accept', onPress: () => answer(true) },
        ],
      );
      return;
    }
    if ((n.type === 'new_follower' || n.type === 'follow_accepted') && n.actor_handle)
      return router.push(`/u/${n.actor_handle}`);
    if (n.type === 'reach_milestone') return router.push('/analytics');
    if (n.type === 'moderation') {
      if (n.payload.kind === 'account_review') return router.push(n.payload.about === 'name' ? '/name-review' : '/verify');
      if (n.payload.kind === 'business_application')
        return router.push(n.payload.about === 'place' ? '/business/places' : '/business/apply');
      const status = String(n.payload.status ?? '');
      const appealable = n.payload.appealable === true || status === 'removed' || status === 'flagged';
      const targetType = (n.payload.target_type as string) ?? (n.post_id ? 'post' : n.comment_id ? 'comment' : 'account');
      const targetId = (n.payload.target_id as string) ?? n.post_id ?? n.comment_id ?? undefined;
      if (appealable && (targetId || targetType === 'account')) {
        return router.push({
          pathname: '/appeal',
          params: { targetType, ...(targetId ? { targetId } : {}), reason: String(n.payload.reason ?? '') },
        });
      }
      if (n.post_id) return router.push(`/post/${n.post_id}/edit`);
      return;
    }
    if (n.type === 'like' && n.post_id) return router.push(`/post/${n.post_id}/likers`);
    if ((n.type === 'comment' || n.type === 'reply' || n.type === 'comment_reaction' || n.type === 'mention') && n.post_id)
      return router.push(`/post/${n.post_id}`);
    if (n.type === 'mention' && n.actor_handle) return router.push(`/u/${n.actor_handle}`);
    if (n.type === 'message')
      return n.payload.conversation_id
        ? router.push(`/conversation/${String(n.payload.conversation_id)}`)
        : router.push('/messages');
    if (n.type === 'partnership_request') return router.push('/settings/partnerships');
    if (n.type === 'schedule_update') {
      if (n.post_id) return router.push(`/post/${n.post_id}`);
      return router.push('/schedule');
    }
    if (n.type === 'video_update') {
      if (n.payload.outcome === 'no_groups' && n.post_id) return router.push(`/post/${n.post_id}/edit`);
      if (n.post_id) return router.push(`/post/${n.post_id}`);
      if (n.payload.outcome === 'draft') return router.push('/drafts');
      return;
    }
    if ((n.type === 'collab_invite' || n.type === 'collab_update') && n.post_id)
      return router.push(`/post/${n.post_id}`);
    if (n.type === 'partnership_update' && n.post_id) return router.push(`/post/${n.post_id}`);
    if (n.type === 'creator_digest') return router.push('/analytics');
    if (n.type === 'new_login' || n.type === 'backup_code_attempts') {
      // Part 14C: "This wasn't me" → sign out EVERYWHERE + password-reset email.
      Alert.alert(
        n.type === 'new_login' ? 'New login to your account' : 'Backup code attempts blocked',
        n.type === 'new_login'
          ? `Your account was used on a new ${String(n.payload.platform ?? '')} device. If this was you (new phone, reinstall), you can ignore this.`
          : 'Someone tried several wrong backup codes on your account, so recovery is paused for an hour. If this was you mistyping, you can ignore this.',
        [
          { text: 'It was me', style: 'cancel' },
          {
            text: "This wasn't me",
            style: 'destructive',
            onPress: () => {
              void (async () => {
                try {
                  const { secureAccount } = await import('@/lib/security');
                  await secureAccount();
                  Alert.alert(
                    'Account secured',
                    'Every device is signed out and a password-reset email is on its way. If it’s not in your inbox, check Junk or Spam.',
                  );
                } catch {
                  Alert.alert(
                    "Couldn't secure automatically",
                    'Change your password now from the sign-in screen.',
                  );
                } finally {
                  const { supabase: sb } = await import('@/lib/supabase');
                  await sb.auth.signOut().catch(() => {});
                }
              })();
            },
          },
        ],
      );
      return;
    }
    if (n.type === 'team_invite') {
      const handle = String(n.payload.business_handle ?? n.actor_handle ?? '');
      const role = String(n.payload.role ?? 'team member');
      const respond = async (accept: boolean) => {
        try {
          const { data, error } = await supabase.rpc('resolve_handle', { _handle: handle });
          if (error || !data) throw error ?? new Error('not found');
          await respondTeamInvite(data as string, accept);
          Alert.alert(accept ? 'You joined the team' : 'Invite declined');
          void load();
        } catch {
          Alert.alert("Couldn't respond", 'The invite may have been withdrawn.');
        }
      };
      Alert.alert(
        `Join @${handle}'s team?`,
        `They've invited you as ${role === 'admin' ? 'an admin' : `a ${role}`}. You'd use your own login; what you do for them is recorded for the owner.`,
        [
          { text: 'Decline', style: 'destructive', onPress: () => void respond(false) },
          { text: 'Not now', style: 'cancel' },
          { text: 'Accept', onPress: () => void respond(true) },
        ],
      );
      return;
    }
  }

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Notifications' }} />
      {error ? (
        <View style={styles.center}>
          <ThemedText type="small" themeColor="textSecondary">
            Couldn&apos;t load notifications.
          </ThemedText>
          <Button title="Retry" variant="secondary" onPress={load} />
        </View>
      ) : rows === null ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.textSecondary} />
        </View>
      ) : rows.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name="notifications-outline" size={40} color={theme.textSecondary} />
          <ThemedText type="small" themeColor="textSecondary">
            No notifications yet.
          </ThemedText>
        </View>
      ) : (
        <FlatList
          data={grouped(rows)}
          keyExtractor={(it) => ('header' in it ? `h-${it.header}` : it.id)}
          renderItem={({ item }) =>
            'header' in item ? (
              <ThemedText type="smallBold" themeColor="textSecondary" style={styles.groupHeader}>
                {item.header}
              </ThemedText>
            ) : (
              <Row n={item} onPress={() => open(item)} />
            )
          }
          refreshControl={<RefreshControl {...refresh} tintColor={theme.textSecondary} />}
        />
      )}
    </ThemedView>
  );
}

// Part 15: the activity tab groups by time — Today / This week / Earlier.
type GroupedRow = InboxNotification | { header: string };
function grouped(rows: InboxNotification[]): GroupedRow[] {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgo = startOfDay - 6 * 24 * 3600 * 1000;
  const out: GroupedRow[] = [];
  let current: string | null = null;
  for (const n of rows) {
    const t = new Date(n.created_at).getTime();
    const bucket = t >= startOfDay ? 'Today' : t >= weekAgo ? 'This week' : 'Earlier';
    if (bucket !== current) {
      current = bucket;
      out.push({ header: bucket });
    }
    out.push(n);
  }
  return out;
}

function Row({ n, onPress }: { n: InboxNotification; onPress: () => void }) {
  const theme = useTheme();
  const unread = !n.read_at;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: unread ? theme.backgroundElement : 'transparent',
          opacity: pressed ? 0.7 : 1,
        },
      ]}>
      {leading(n, theme)}
      <View style={styles.body}>
        <ThemedText type="small" numberOfLines={2}>
          {n.actor_handle ? (
            <ThemedText type="smallBold">
              @{n.actor_handle}
              <InlineTick handle={n.actor_handle} />{' '}
            </ThemedText>
          ) : null}
          {message(n)}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {formatRelative(n.created_at)}
        </ThemedText>
      </View>
      {n.post_thumbnail ? (
        <Image source={mediaSource(n.post_thumbnail)} style={styles.thumb} contentFit="cover" />
      ) : null}
    </Pressable>
  );
}

function leading(n: InboxNotification, theme: ReturnType<typeof useTheme>) {
  if (n.type === 'new_login' || n.type === 'backup_code_attempts')
    return <Badge icon="lock-closed" bg="#B3261E" />;
  if (n.type === 'creator_digest') return <Badge icon="stats-chart" bg="#FF7A18" />;
  if (n.type === 'reach_milestone') return <Badge icon="rocket" bg="#2E7D46" />;
  if (n.type === 'video_update') return <Badge icon="videocam" bg="#FF7A18" />;
  if (n.type === 'moderation') return <Badge icon="shield-checkmark" bg={theme.textSecondary} />;
  if (n.actor_avatar_url)
    return <Image source={{ uri: n.actor_avatar_url }} style={styles.avatar} contentFit="cover" />;
  return (
    <View
      style={[styles.avatar, styles.avatarFallback, { backgroundColor: theme.backgroundSelected }]}>
      <ThemedText type="smallBold">
        {(n.actor_display_name ?? '?').slice(0, 1).toUpperCase()}
      </ThemedText>
    </View>
  );
}
function Badge({ icon, bg }: { icon: keyof typeof Ionicons.glyphMap; bg: string }) {
  return (
    <View style={[styles.avatar, styles.avatarFallback, { backgroundColor: bg }]}>
      <Ionicons name={icon} size={20} color="#fff" />
    </View>
  );
}

function message(n: InboxNotification): string {
  switch (n.type) {
    case 'new_follower':
      return 'started following you';
    case 'follow_request':
      return 'requested to follow you';
    case 'follow_accepted':
      return 'accepted your follow request';
    case 'follow_invite':
      return 'invited you to follow them — tap to respond';
    case 'parent_request':
      return n.payload.purpose === 'join'
        ? 'asked you, as their parent, to agree to their Phixr account — tap to answer'
        : 'asked you, as their parent, to let their account be public — tap to answer';
    case 'parent_update':
      if (n.payload.purpose === 'join')
        return n.payload.outcome === 'approved'
          ? 'Your parent agreed — your account is ready'
          : n.payload.outcome === 'declined'
            ? 'Your parent didn’t agree to your account'
            : 'Your parent paused your account';
      return n.payload.outcome === 'approved'
        ? 'Your parent agreed — your account is now public'
        : n.payload.outcome === 'declined'
          ? 'Your parent didn’t agree to a public account'
          : 'Your parent withdrew their approval, so your account is private again';
    case 'comment':
      return n.count > 1
        ? `and ${n.count - 1} others commented on your post`
        : 'commented on your post';
    case 'reply':
      return n.count > 1
        ? `and ${n.count - 1} others replied to your comment`
        : 'replied to your comment';
    case 'comment_reaction':
      return `reacted ${n.payload.emoji ?? ''} to your comment`;
    case 'message':
      return 'sent you a message';
    case 'mention':
      return n.comment_id ? 'mentioned you in a comment' : 'mentioned you in a post';
    case 'like':
      // Verified highlight (brief 4B): "The Rock liked your post". Grouped
      // sensibly; quiet likers are counted but never named.
      return n.count > 1
        ? n.actor_display_name
          ? `and ${n.count - 1} other${n.count - 1 === 1 ? '' : 's'} liked your post`
          : `${n.count} people liked your post`
        : n.actor_display_name
          ? 'liked your post'
          : 'Someone liked your post';
    case 'reach_milestone':
      return `Your post reached ${Number(n.payload.milestone ?? 0).toLocaleString()}+ people 🎉`;
    case 'moderation':
      // Business decisions, replies and team messages carry their own words.
      if (typeof n.payload.message === 'string' && n.payload.message) return n.payload.message;
      return n.payload.status === 'approved'
        ? 'Your post is live'
        : n.payload.status === 'flagged'
          ? 'Your post is under review'
          : n.payload.status === 'removed'
            ? 'A post was removed for breaking guidelines'
            : 'Post update';
    case 'partnership_request':
      return 'wants to name your business in a paid partnership';
    case 'schedule_update':
      return n.payload.outcome === 'published'
        ? (n.payload.kind === 'story' ? 'Your scheduled story is live' : 'Your scheduled post is live')
        : n.payload.outcome === 'held'
          ? 'Your scheduled post is held for review'
          : `Your scheduled post failed: ${String(n.payload.reason ?? 'unknown reason')}`;
    case 'video_update':
      return n.payload.outcome === 'published'
        ? 'Your video is live'
        : n.payload.outcome === 'held'
          ? 'Your video is being checked before others see it'
          : n.payload.outcome === 'no_groups'
            ? 'Your video is ready, but the groups you picked have gone — tap to choose who sees it'
            : n.payload.outcome === 'rejected'
              ? 'Your video can’t be posted because it doesn’t meet our content guidelines'
              : n.payload.outcome === 'draft'
                ? `Your video couldn’t be posted, so it’s in your drafts: ${String(n.payload.reason ?? '')}`
                : 'Your video couldn’t be prepared. Try posting it again';
    case 'collab_invite':
      return 'invited you to be a co-author';
    case 'collab_update':
      return n.payload.left === true
        ? 'left your collab post'
        : n.payload.accepted === true
          ? 'accepted your co-author invite'
          : 'declined your co-author invite';
    case 'team_invite':
      return `invited you to their team as ${String(n.payload.role ?? 'a member')} — tap to respond`;
    case 'new_login':
      return `New login on a ${String(n.payload.platform ?? 'new')} device — tap if this wasn't you`;
    case 'backup_code_attempts':
      return 'Several wrong backup codes were tried — recovery is paused for an hour. Tap if this wasn’t you';
    case 'creator_digest':
      return `Your week: ${Number(n.payload.views ?? 0).toLocaleString()} views${n.payload.like_pct != null ? `, ${n.payload.like_pct}% liked` : ''} — see your dashboard`;
    case 'partnership_update':
      return n.payload.revoked === true
        ? 'withdrew their name from your paid partnership'
        : n.payload.accepted === true
          ? 'approved your paid partnership'
          : 'declined your paid partnership';
    default:
      return '';
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  avatar: { width: 44, height: 44, borderRadius: 22 },
  groupHeader: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4, textTransform: 'uppercase', letterSpacing: 0.5 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, gap: 2 },
  thumb: { width: 44, height: 44, borderRadius: 6, backgroundColor: '#111' },
});
