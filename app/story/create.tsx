import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BRAND } from '@/constants/config';
import { ThemedText } from '@/components/themed-text';
import { useAuth } from '@/lib/auth-context';
import { listGroups, type AudienceGroup } from '@/lib/groups';
import { createStory } from '@/lib/stories';
import { UploadFailed, UploadRejected, uploadToPipeline } from '@/lib/upload';
import { useTrimmedLoop } from '@/lib/use-trimmed-loop';
import { STORY_SECONDS, trimFromParams } from '@/lib/video-trim';
import { AppTextInput } from '@/components/ui/app-text';

const MAX_SECONDS = STORY_SECONDS;

export default function StoryCreateScreen() {
  const { uri, type, from, to } = useLocalSearchParams<{
    uri: string;
    type: 'image' | 'video';
    from?: string;
    to?: string;
  }>();
  const trim = useMemo(() => trimFromParams(from, to), [from, to]);
  const insets = useSafeAreaInsets();
  // A private account's stories only ever reach its followers.
  const isPrivate = useAuth().profile?.is_private === true;

  const [overlay, setOverlay] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  // Audience (Part 4A): everyone-you-allow (default) or specific groups.
  const [groups, setGroups] = useState<AudienceGroup[]>([]);
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  useEffect(() => {
    void listGroups()
      .then(setGroups)
      .catch(() => {});
  }, []);

  // Closed while it's going up: stop, and post nothing.
  const gone = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      cancel.current?.();
    };
  }, []);

  const player = useVideoPlayer(type === 'video' ? uri : null, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  useTrimmedLoop(player, trim);

  const share = async () => {
    if (busy || !uri) return;
    // Before uploading it, not after.
    const seconds = trim ? (trim.endMs - trim.startMs) / 1000 : player.duration;
    if (type === 'video' && seconds > MAX_SECONDS + 0.5) {
      Alert.alert('Too long for a story', `Story videos are up to ${MAX_SECONDS} seconds.`);
      return;
    }
    setBusy(true);
    const aborter = {
      aborted: false,
      onAbort: (cb: () => void) => {
        cancel.current = () => {
          aborter.aborted = true;
          cb();
        };
      },
    };
    cancel.current = () => {
      aborter.aborted = true;
    };
    try {
      // Same upload pipeline as posts: EXIF strip, adult + CSAM scan, transcode.
      const result = await uploadToPipeline(
        { uri, type: type ?? 'image', mime: type === 'video' ? 'video/mp4' : 'image/jpeg', trim },
        () => {},
        aborter,
      );
      if (gone.current) return;
      if (result.moderation_status === 'flagged' || result.moderation_status === 'removed') {
        Alert.alert('Blocked', 'That media was blocked by our safety check.');
        setBusy(false);
        return;
      }
      await createStory(
        result.media_url,
        result.thumbnail_url,
        result.media_type,
        result.duration_seconds,
        overlay.trim() || undefined,
        groupIds.length > 0 ? 'groups' : 'default',
        groupIds,
      );
      if (gone.current) return;
      router.dismissAll?.();
      router.replace('/following');
    } catch (e) {
      if (gone.current) return;
      setBusy(false);
      const why = String((e as { message?: unknown })?.message ?? '');
      Alert.alert(
        'Could not post',
        e instanceof UploadRejected
          ? 'That media was blocked by our safety check.'
          : why.includes('video_too_long')
            ? `Story videos are up to ${MAX_SECONDS} seconds.`
            : e instanceof UploadFailed
              ? why
              : 'Check your connection and try again.',
      );
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar style="light" />
      {type === 'video' ? (
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          nativeControls={false}
          pointerEvents="none"
        />
      ) : (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
      )}

      {/* overlay preview */}
      {overlay.trim() && !editing ? (
        <Pressable style={styles.overlayWrap} onPress={() => setEditing(true)}>
          <ThemedText type="title" style={styles.overlayText}>
            {overlay}
          </ThemedText>
        </Pressable>
      ) : null}

      {editing ? (
        <View style={styles.editLayer}>
          <AppTextInput
            value={overlay}
            onChangeText={setOverlay}
            placeholder="Type text or emoji…"
            placeholderTextColor="rgba(255,255,255,0.6)"
            style={styles.editInput}
            autoFocus
            multiline
            onBlur={() => setEditing(false)}
          />
          <Pressable onPress={() => setEditing(false)} style={styles.doneBtn}>
            <ThemedText type="smallBold" style={{ color: '#fff' }}>
              Done
            </ThemedText>
          </Pressable>
        </View>
      ) : null}

      <View style={[styles.top, { top: insets.top + 12 }]}>
        <Pressable onPress={() => router.back()} hitSlop={10}>
          <Ionicons name="close" size={28} color="#fff" style={styles.closeIcon} />
        </Pressable>
        {/* Images arrive already edited (text burned in via the shared editor). Video
            bypasses the editor, so it keeps the lightweight view-time text overlay. */}
        {type === 'video' && !editing ? (
          <Pressable onPress={() => setEditing(true)} hitSlop={10} style={styles.aa}>
            <ThemedText type="smallBold" style={{ color: '#fff' }}>
              Aa
            </ThemedText>
          </Pressable>
        ) : null}
      </View>

      {/* Audience chip + picker (only shown when the user has groups). Members
          never see which audience a story used — this is the owner's view only. */}
      {groups.length > 0 ? (
        <Pressable
          onPress={() => setPickerOpen((v) => !v)}
          style={[styles.audienceChip, { bottom: insets.bottom + 16 }]}>
          <Ionicons name={groupIds.length > 0 ? 'people' : 'earth'} size={16} color="#fff" />
          <ThemedText type="smallBold" style={{ color: '#fff' }}>
            {groupIds.length === 0
              ? isPrivate
                ? 'Followers'
                : 'Everyone'
              : groups
                  .filter((g) => groupIds.includes(g.id))
                  .map((g) => g.name)
                  .join(', ')}
          </ThemedText>
        </Pressable>
      ) : null}
      {pickerOpen ? (
        <View style={[styles.audienceSheet, { bottom: insets.bottom + 64 }]}>
          <Pressable
            onPress={() => {
              setGroupIds([]);
              setPickerOpen(false);
            }}
            style={styles.audienceRow}>
            <Ionicons name="earth" size={18} color="#fff" />
            <ThemedText type="smallBold" style={{ color: '#fff' }}>
              Everyone you allow
            </ThemedText>
            {groupIds.length === 0 ? <Ionicons name="checkmark" size={18} color="#fff" /> : null}
          </Pressable>
          {groups.map((g) => {
            const on = groupIds.includes(g.id);
            return (
              <Pressable
                key={g.id}
                onPress={() =>
                  setGroupIds((prev) => (on ? prev.filter((x) => x !== g.id) : [...prev, g.id]))
                }
                style={styles.audienceRow}>
                <Ionicons name="people" size={18} color="#fff" />
                <ThemedText type="smallBold" style={{ color: '#fff' }}>
                  {g.name}
                </ThemedText>
                {on ? <Ionicons name="checkmark" size={18} color="#fff" /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <Pressable
        onPress={share}
        disabled={busy}
        style={[styles.share, { bottom: insets.bottom + 16, backgroundColor: BRAND.accent }]}>
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <>
            <ThemedText type="smallBold" style={{ color: '#fff' }}>
              Add to story
            </ThemedText>
            <Ionicons name="arrow-forward" size={18} color="#fff" />
          </>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  overlayWrap: { position: 'absolute', top: '45%', left: 20, right: 20, alignItems: 'center' },
  overlayText: {
    color: '#fff',
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 6,
    textShadowOffset: { width: 0, height: 1 },
  },
  editLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  editInput: {
    color: '#fff',
    fontSize: 26,
    fontWeight: '700',
    textAlign: 'center',
    maxHeight: 200,
  },
  doneBtn: {
    position: 'absolute',
    top: 60,
    right: 20,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  // Reads on a white picture too.
  closeIcon: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowRadius: 6, textShadowOffset: { width: 0, height: 0 } },
  top: {
    position: 'absolute',
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  aa: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  share: {
    position: 'absolute',
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 999,
  },
  audienceChip: {
    position: 'absolute',
    left: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: 'rgba(0,0,0,0.55)',
    maxWidth: '55%',
  },
  audienceSheet: {
    position: 'absolute',
    left: 16,
    gap: 2,
    padding: 8,
    borderRadius: 14,
    backgroundColor: 'rgba(0,0,0,0.75)',
  },
  audienceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
});
