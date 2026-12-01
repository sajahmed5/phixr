import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { discardAutosaveOf } from '@/lib/drafts';
import { useOutbox } from '@/lib/outbox-provider';
import { useUpload } from '@/lib/upload-manager';
import { useVideoJobs, videoJobText } from '@/lib/use-video-jobs';
import type { VideoJob } from '@/lib/video-jobs';

/**
 * App-wide status for a composition that's uploading/posting in the background. Hidden
 * on the compose screen itself (which shows its own status). Lets the user navigate away
 * while an upload continues, notifies on completion, and offers retry on failure — all
 * without re-entering the caption/tags (the draft is held in the manager).
 */
export function UploadBanner() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const { composition, retryUpload, submit, clear } = useUpload();

  // Auto-dismiss the success banner shortly after posting.
  useEffect(() => {
    if (composition?.postedId) {
      const t = setTimeout(() => clear(), 4000);
      return () => clearTimeout(t);
    }
  }, [composition?.postedId, clear]);

  // Videos on their way to being posted, from the moment Post is pressed.
  const jobs = useVideoJobs();
  const { posts: queued } = useOutbox();
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const job = jobs.find(
    (j) =>
      (j.handed || queued.some((p) => p.id === j.id && p.status === 'sending')) &&
      hidden[j.id] !== (j.outcome ?? j.stage),
  );
  // Over a full-screen player or editor it would cover what's being watched or made.
  const busy = /^\/(compose|edit|trim|watch|story)/.test(pathname);

  if (!composition && job && !busy) {
    return <JobBanner job={job} onHide={() => setHidden((h) => ({ ...h, [job.id]: job.outcome ?? job.stage }))} />;
  }
  if (!composition || pathname === '/compose') return null;

  const { phase, progress, posting, postedId, postError, submitRequested } = composition;

  let content: {
    icon: keyof typeof Ionicons.glyphMap;
    text: string;
    action?: { label: string; onPress: () => void };
    tone: 'info' | 'success' | 'error';
  } | null = null;

  if (postedId) {
    content = { icon: 'checkmark-circle', text: 'Posted', tone: 'success' };
  } else if (postError) {
    content = {
      icon: 'alert-circle',
      text: /other account/.test(postError) ? postError : "Couldn't post",
      tone: 'error',
      action: { label: 'Retry', onPress: submit },
    };
  } else if (phase === 'failed') {
    content = {
      icon: 'cloud-offline',
      text: 'Upload failed',
      tone: 'error',
      action: { label: 'Retry', onPress: retryUpload },
    };
  } else if (phase === 'rejected') {
    content = {
      icon: 'close-circle',
      text: "This media can't be posted",
      tone: 'error',
      action: { label: 'Dismiss', onPress: () => clear() },
    };
  } else if (posting || (phase === 'uploading' && submitRequested)) {
    content = {
      icon: 'cloud-upload',
      text: `Posting… ${Math.round(progress * 100)}%`,
      tone: 'info',
    };
  } else if (phase === 'uploading') {
    content = {
      icon: 'cloud-upload',
      text: `Uploading… ${Math.round(progress * 100)}%`,
      tone: 'info',
      action: { label: 'Open', onPress: () => router.push('/compose') },
    };
  } else if (phase === 'ready') {
    content = {
      icon: 'checkmark-circle',
      text: 'Ready to post',
      tone: 'info',
      action: { label: 'Finish', onPress: () => router.push('/compose') },
    };
  }
  if (!content) return null;

  const toneColor =
    content.tone === 'success' ? '#2E7D46' : content.tone === 'error' ? theme.danger : theme.text;

  return (
    <View style={[styles.wrap, { top: insets.top + 6 }]} pointerEvents="box-none">
      <View
        style={[
          styles.banner,
          { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        ]}>
        <Ionicons name={content.icon} size={18} color={toneColor} />
        <ThemedText type="small" style={styles.text} numberOfLines={1}>
          {content.text}
        </ThemedText>
        {content.action ? (
          <Pressable onPress={content.action.onPress} hitSlop={8} accessibilityRole="button">
            <ThemedText type="smallBold" style={{ color: BRAND.accent }}>
              {content.action.label}
            </ThemedText>
          </Pressable>
        ) : null}
        {/* Cancel an in-progress upload/post (aborts the transfer + drops the draft). */}
        {content.tone === 'info' ? (
          <Pressable
            onPress={() => {
              const sent = composition.result?.media_url;
              if (sent) void discardAutosaveOf(sent).catch(() => {});
              clear();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Cancel upload">
            <Ionicons name="close" size={16} color={theme.textSecondary} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const OUTCOME = {
  live: { icon: 'checkmark-circle', text: 'Your video is live', color: '#2E7D46' },
  held: { icon: 'time', text: 'Your video is being checked', color: null },
  rejected: { icon: 'close-circle', text: "Your video can't be posted", color: null },
  failed: { icon: 'alert-circle', text: "Your video couldn't be posted", color: null },
} as const;

function JobBanner({ job, onHide }: { job: VideoJob; onHide: () => void }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const done = job.outcome ? OUTCOME[job.outcome] : null;
  const now = videoJobText(job);
  const see = job.outcome === 'live' || job.outcome === 'held';
  return (
    <View style={[styles.wrap, { top: insets.top + 6 }]} pointerEvents="box-none">
      <View
        style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}
        accessibilityLiveRegion="polite">
        <View style={styles.row}>
          <Ionicons
            name={done ? done.icon : job.stage === 'processing' ? 'hourglass-outline' : 'cloud-upload'}
            size={20}
            color={done?.color ?? (done && !see ? theme.danger : theme.text)}
          />
          <View style={styles.grow}>
            <ThemedText type="smallBold">{done ? done.text : now.title}</ThemedText>
            {done ? null : (
              <ThemedText type="small" themeColor="textSecondary">
                {now.detail}
              </ThemedText>
            )}
          </View>
          {see ? (
            <Pressable
              onPress={() => {
                onHide();
                router.push(`/post/${job.id}`);
              }}
              hitSlop={8}
              accessibilityRole="button">
              <ThemedText type="smallBold" style={{ color: BRAND.accent }}>
                See it
              </ThemedText>
            </Pressable>
          ) : null}
          <Pressable onPress={onHide} hitSlop={8} accessibilityRole="button" accessibilityLabel="Hide this">
            <Ionicons name="close" size={18} color={theme.textSecondary} />
          </Pressable>
        </View>
        {!done && now.fraction !== null ? (
          <View style={[styles.track, { backgroundColor: theme.backgroundSelected }]}>
            <View style={[styles.fill, { width: `${Math.round(now.fraction * 100)}%` }]} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '92%',
    padding: 14,
    gap: 10,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  grow: { flex: 1 },
  track: { height: 5, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 5, borderRadius: 3, backgroundColor: BRAND.accent },
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', zIndex: 100 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: '92%',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  text: { flexShrink: 1 },
});
