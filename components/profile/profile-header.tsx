import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { StoryAvatar } from '@/components/ui/story-avatar';
import { Tick } from '@/components/ui/tick';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { formatCount } from '@/lib/format';
import type { ProfileOverview } from '@/lib/profile';

type Props = {
  profile: ProfileOverview;
  /** Own profile only: nobody can see anyone else's follower lists. */
  onPressFollowers?: () => void;
  onPressFollowing?: () => void;
  /** Points balance, shown first in the stats row (own profile). Omit on others' profiles. */
  points?: number | null;
  onPressPoints?: () => void;
  /** Part 11: set on the own-profile tab — tapping the name opens the switcher. */
  onPressIdentity?: () => void;
  /** Part 12C: profile category shown under the name. */
  category?: string | null;
  /** Buttons under the stats (Edit / Share, or Follow / ⋯). */
  action?: React.ReactNode;
  /** Space above the cover's content: the status bar (and the nav bar on pushed screens). */
  topInset?: number;
  /** Row drawn at the top of the cover (bell + gear on your own tab). */
  topBar?: React.ReactNode;
  /** Own profile: the "Cover" button and the avatar's pencil. */
  onEditCover?: () => void;
  onEditProfile?: () => void;
};

const WHITE = '#fff';
const SHADOW = { textShadowColor: 'rgba(0,0,0,0.35)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 };

/**
 * Profile header, report #106 ("like the reference"): a cover — the person's photo
 * or colour, Phixr orange by default — with the avatar, name, handle and bio
 * centred on it; then a card that overlaps the cover holding the stats row
 * (Points · Posts · Followers · Following) and the action buttons.
 */
export function ProfileHeader({
  profile,
  onPressFollowers,
  onPressFollowing,
  points,
  onPressPoints,
  onPressIdentity,
  category,
  action,
  topInset = 0,
  topBar,
  onEditCover,
  onEditProfile,
}: Props) {
  const theme = useTheme();
  const photo = profile.cover_url ?? null;
  const coverColor = photo ? '#222' : (profile.cover_color ?? BRAND.accent);
  const pos = Math.min(100, Math.max(0, profile.cover_position ?? 50));

  return (
    <View>
      <View style={[styles.cover, { backgroundColor: coverColor, paddingTop: topInset }]}>
        {photo ? (
          <>
            <Image
              source={{ uri: photo }}
              style={StyleSheet.absoluteFill}
              contentFit="cover"
              contentPosition={{ top: `${pos}%`, left: '50%' }}
              transition={150}
              accessibilityIgnoresInvertColors
            />
            {/* Keeps white text readable on any photo. */}
            <View style={[StyleSheet.absoluteFill, styles.scrim]} />
          </>
        ) : null}

        <View style={styles.topBar}>
          <View style={styles.topSide}>{topBar}</View>
          {onEditCover ? (
            <Pressable
              onPress={onEditCover}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Change cover"
              style={({ pressed }) => [styles.coverBtn, pressed && { opacity: 0.7 }]}>
              <Ionicons name="camera-outline" size={14} color={WHITE} />
              <ThemedText type="small" style={styles.coverBtnText}>
                Cover
              </ThemedText>
            </Pressable>
          ) : null}
        </View>

        <View style={styles.centre}>
          <View>
            <View style={styles.avatarRing}>
              <StoryAvatar
                userId={profile.id}
                uri={profile.avatar_url}
                name={profile.display_name}
                handle={profile.handle}
                size={96}
                refreshKey={profile.follow_status}
              />
            </View>
            {onEditProfile ? (
              <Pressable
                onPress={onEditProfile}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Edit profile"
                style={[styles.pencil, { backgroundColor: theme.background }]}>
                <Ionicons name="pencil" size={14} color={BRAND.accent} />
              </Pressable>
            ) : null}
          </View>

          {/* Part 11: on your OWN profile the name opens the account switcher. */}
          <Pressable
            onPress={onPressIdentity}
            disabled={!onPressIdentity}
            accessibilityRole={onPressIdentity ? 'button' : undefined}
            accessibilityLabel={onPressIdentity ? 'Switch account' : undefined}
            style={styles.identityRow}>
            <ThemedText type="subtitle" style={[styles.name, SHADOW]} numberOfLines={1}>
              {profile.display_name}
            </ThemedText>
            <Tick handle={profile.handle} size={20} disc explain />
            {onPressIdentity ? <Ionicons name="chevron-down" size={16} color={WHITE} /> : null}
          </Pressable>
          <ThemedText type="small" style={[styles.onCover, styles.handle, SHADOW]} numberOfLines={1}>
            @{profile.handle}
            {category ? `  ·  ${category}` : ''}
            {profile.is_private ? '  ·  Private' : ''}
          </ThemedText>
          {profile.bio ? (
            <ThemedText type="small" style={[styles.onCover, styles.bio, SHADOW]} numberOfLines={3}>
              {profile.bio}
            </ThemedText>
          ) : null}
        </View>
      </View>

      <View style={[styles.card, { backgroundColor: theme.background }]}>
        {profile.shielded ? null : (
        <View style={styles.stats}>
          {points != null ? (
            <Stat value={points} label="Points" onPress={onPressPoints} accent icon />
          ) : null}
          <Stat value={profile.post_count} label={profile.post_count === 1 ? 'Post' : 'Posts'} />
          <Stat
            value={profile.follower_count}
            label={profile.follower_count === 1 ? 'Follower' : 'Followers'}
            onPress={onPressFollowers}
          />
          <Stat value={profile.following_count} label="Following" onPress={onPressFollowing} />
        </View>
        )}
        {action}
      </View>
    </View>
  );
}

function Stat({
  value,
  label,
  onPress,
  accent,
  icon,
}: {
  value: number;
  label: string;
  onPress?: () => void;
  accent?: boolean;
  icon?: boolean;
}) {
  const body = (
    <View style={styles.stat}>
      <View style={styles.statValueRow}>
        <ThemedText
          type="subtitle"
          style={[styles.statValue, accent && { color: BRAND.accent }]}
          numberOfLines={1}
          adjustsFontSizeToFit>
          {formatCount(value)}
        </ThemedText>
        {icon ? <Ionicons name="sparkles" size={12} color={BRAND.accent} style={styles.sparkle} /> : null}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
    </View>
  );
  return onPress ? (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${formatCount(value)} ${label}`}
      style={styles.statPress}>
      {body}
    </Pressable>
  ) : (
    <View style={styles.statPress}>{body}</View>
  );
}

const styles = StyleSheet.create({
  cover: { paddingBottom: 36, overflow: 'hidden' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.28)' },
  topBar: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  topSide: { ...StyleSheet.absoluteFill, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  coverBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.3)',
  },
  coverBtnText: { color: WHITE, fontWeight: '600' },
  centre: { alignItems: 'center', paddingHorizontal: 24, gap: 2 },
  avatarRing: { padding: 3, borderRadius: 999, backgroundColor: WHITE },
  pencil: {
    position: 'absolute',
    right: 0,
    bottom: 2,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', marginTop: 8 },
  name: { fontSize: 26, lineHeight: 32, flexShrink: 1, color: WHITE },
  onCover: { color: WHITE, textAlign: 'center' },
  handle: { opacity: 0.95 },
  bio: { marginTop: 4 },
  card: {
    marginTop: -20,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
    gap: 14,
  },
  stats: { flexDirection: 'row' },
  statPress: { flex: 1 },
  stat: { alignItems: 'center', gap: 2 },
  statValueRow: { flexDirection: 'row', alignItems: 'flex-start' },
  statValue: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  sparkle: { marginLeft: 1, marginTop: -2 },
});
