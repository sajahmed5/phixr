/* eslint-disable react-hooks/immutability -- Reanimated shared values (translateY, the
   animated keyboard) are intentionally mutated from worklets/effects; the rule's
   "don't mutate" heuristic doesn't model shared values. */
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useContext, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CommentComposer } from '@/components/comments/comment-composer';
import { CommentItem } from '@/components/comments/comment-item';
import { ReportFab } from '@/components/report-issue';
import { ThemedText } from '@/components/themed-text';
import { ActionMenu, type ActionOption } from '@/components/ui/action-menu';
import { useAuth } from '@/lib/auth-context';
import { FormMessage } from '@/components/ui/form-message';
import { parseCommentMedia } from '@/lib/comment-media';
import { confirm } from '@/lib/confirm';
import { LeaveSheetContext, type LeaveSheet } from '@/lib/leave-sheet';
import { useAndroidBack } from '@/lib/use-android-back';
import { useKeyboardHeight } from '@/lib/use-keyboard-height';
import { useComments } from '@/lib/use-comments';
import type { CommentView } from '@/lib/comments';
import { useTheme } from '@/hooks/use-theme';

const REPORT_REASONS = [
  'Spam',
  'Harassment or hate',
  'Inappropriate content',
  "Doesn't match the tags",
  'Other',
];

export function CommentSheet({
  postId,
  postOwnerId,
  onClose,
  onCountDelta,
}: {
  postId: string;
  /** Part 12E: lets the post owner pin comments from the ⋯ menu. */
  postOwnerId?: string;
  onClose: () => void;
  onCountDelta?: (delta: number) => void;
}) {
  const router = useRouter();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const sheetHeight = Math.round(height * 0.68);

  const c = useComments(postId, onCountDelta);

  const [replyTarget, setReplyTarget] = useState<CommentView | null>(null);
  const [editTarget, setEditTarget] = useState<CommentView | null>(null);
  const [moreTarget, setMoreTarget] = useState<CommentView | null>(null);
  const [reportTarget, setReportTarget] = useState<CommentView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // --- sheet animation -------------------------------------------------------
  const translateY = useSharedValue(sheetHeight);
  // Reanimated can lose where a finished animation ended if the phone stalls for a couple of
  // seconds, and the next redraw goes back to the start: off-screen, with this window still on
  // top swallowing every tap. So once it's open, React holds it open too.
  const [opened, setOpened] = useState(false);
  // Plain state, not useAnimatedKeyboard: this sheet lives inside a react-native
  // <Modal> (its own native window), where the Reanimated keyboard hook doesn't track —
  // the composer sat hidden BEHIND the keyboard, which is #9's "I can't see what I'm
  // typing". Keyboard events fire fine in a Modal.
  const keyboard = useKeyboardHeight();

  useEffect(() => {
    translateY.value = withTiming(0, { duration: 260 }, () => runOnJS(setOpened)(true));
  }, [translateY]);

  const dismiss = useCallback(() => {
    translateY.value = withTiming(sheetHeight, { duration: 220 }, (finished) => {
      if (finished) runOnJS(onClose)();
    });
  }, [onClose, sheetHeight, translateY]);

  useAndroidBack(true, dismiss); // hardware back closes the comment sheet, not the post

  const drag = Gesture.Pan()
    .onUpdate((e) => {
      translateY.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 120 || e.velocityY > 700) {
        translateY.value = withTiming(sheetHeight, { duration: 200 }, (finished) => {
          if (finished) runOnJS(onClose)();
        });
      } else {
        translateY.value = withSpring(0, { damping: 22 });
      }
    });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateY.value, [0, sheetHeight], [1, 0], Extrapolation.CLAMP),
  }));

  // A link inside closes this first (and the pop-up it's in, if any).
  const outer = useContext(LeaveSheetContext);
  const leave = useCallback<LeaveSheet>(
    (go) => {
      dismiss();
      if (outer) outer(go);
      else go();
    },
    [dismiss, outer],
  );

  // --- action handlers -------------------------------------------------------
  const openProfile = useCallback(
    (handle: string) => {
      // Open the profile and close the sheet behind it (animated dismiss → onClose).
      leave(() => router.push({ pathname: '/u/[handle]', params: { handle } }));
    },
    [router, leave],
  );

  const onMore = useCallback((comment: CommentView) => setMoreTarget(comment), []);

  const { user: me } = useAuth();
  const moreOptions = useCallback((): ActionOption[] => {
    const t = moreTarget;
    if (!t) return [];
    // Part 12E: the POST owner can pin up to comment_pins_max comments.
    const pinOption: ActionOption[] =
      postOwnerId && me?.id === postOwnerId
        ? [{
            label: (t as unknown as { pinned_at?: string | null }).pinned_at ? 'Unpin comment' : 'Pin comment',
            onPress: async () => {
              try {
                const { pinComment } = await import('@/lib/showcase');
                await pinComment(t.id, !(t as unknown as { pinned_at?: string | null }).pinned_at);
                c.load();
              } catch (e) {
                setNotice(e instanceof Error ? e.message : "Couldn't pin.");
              }
            },
          }]
        : [];
    if (t.is_own) {
      return [
        ...pinOption,
        // A sticker / GIF comment can only be deleted, not edited into text.
        ...(parseCommentMedia(t.body) ? [] : [{ label: 'Edit', onPress: () => setEditTarget(t) }]),
        {
          label: 'Delete',
          destructive: true,
          onPress: async () => {
            if (await confirm('Delete comment?', 'This cannot be undone.', 'Delete')) {
              try {
                await c.remove(t);
              } catch {
                setNotice("Couldn't delete. Try again.");
              }
            }
          },
        },
      ];
    }
    return [
      ...pinOption,
      { label: 'Report', onPress: () => setReportTarget(t) },
      {
        label: `Block @${t.author_handle}`,
        destructive: true,
        onPress: async () => {
          if (
            await confirm(
              `Block @${t.author_handle}?`,
              'You will no longer see their content.',
              'Block',
            )
          ) {
            try {
              await c.block(t.user_id);
              setNotice('Blocked. Their comments are hidden.');
            } catch {
              setNotice("Couldn't block. Try again.");
            }
          }
        },
      },
    ];
  }, [moreTarget, c, me?.id, postOwnerId]);

  const submitComposer = useCallback(
    async (text: string) => {
      if (editTarget) {
        try {
          await c.edit(editTarget, text);
        } catch {
          setNotice("Couldn't save the edit.");
        }
        setEditTarget(null);
        return;
      }
      const parentId = replyTarget ? (replyTarget.parent_id ?? replyTarget.id) : null;
      await c.submit(text, parentId);
      setReplyTarget(null);
    },
    [c, editTarget, replyTarget],
  );

  const composerContext = editTarget
    ? 'Editing your comment'
    : replyTarget
      ? `Replying to @${replyTarget.author_handle}`
      : null;

  return (
    <LeaveSheetContext.Provider value={leave}>
    <Modal transparent visible animationType="none" onRequestClose={dismiss}>
      <GestureHandlerRootView style={styles.flex}>
        <View style={styles.overlay}>
      <Animated.View style={[styles.backdropWrap, backdropStyle, opened && styles.backdropOpen]}>
        <Pressable
          style={styles.backdropPress}
          onPress={dismiss}
          accessibilityLabel="Close comments"
        />
      </Animated.View>

      <Animated.View
        style={[
          styles.sheet,
          { height: sheetHeight, backgroundColor: theme.background },
          { paddingBottom: Math.max(keyboard, insets.bottom) },
          sheetStyle,
          opened && styles.sheetOpen,
        ]}>
        <GestureDetector gesture={drag}>
          <View style={styles.header}>
            <View style={[styles.grabber, { backgroundColor: theme.border }]} />
            <View style={styles.headerRow}>
              <ThemedText type="subtitle" numberOfLines={1} style={{ flexShrink: 1 }}>
                Comments
              </ThemedText>
              <Pressable onPress={dismiss} hitSlop={10} accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={theme.text} />
              </Pressable>
            </View>
          </View>
        </GestureDetector>

        {notice ? (
          <View style={styles.notice}>
            <FormMessage tone="info">{notice}</FormMessage>
            <Pressable onPress={() => setNotice(null)} hitSlop={8}>
              <Ionicons name="close" size={16} color={theme.textSecondary} />
            </Pressable>
          </View>
        ) : null}

        {c.status === 'loading' ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.textSecondary} />
          </View>
        ) : c.status === 'error' ? (
          <View style={styles.center}>
            <ThemedText type="default" themeColor="textSecondary">
              Couldn&apos;t load comments.
            </ThemedText>
            <Pressable onPress={c.load} hitSlop={8}>
              <ThemedText type="linkPrimary">Retry</ThemedText>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={c.comments}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={c.comments.length === 0 ? styles.center : styles.listContent}
            renderItem={({ item }) => (
              <CommentItem
                comment={item}
                expanded={c.expanded.has(item.id)}
                replies={c.repliesByParent[item.id]}
                loadingReplies={c.loadingReplies.has(item.id)}
                onToggleReplies={() => c.toggleReplies(item.id)}
                onReply={setReplyTarget}
                onReact={c.react}
                onMore={onMore}
                onOpenProfile={openProfile}
                onRetry={c.retry}
              />
            )}
            ListEmptyComponent={
              <ThemedText type="default" themeColor="textSecondary">
                No comments yet. Be the first.
              </ThemedText>
            }
            onEndReachedThreshold={0.4}
            onEndReached={c.loadMore}
            ListFooterComponent={
              c.loadingMore ? (
                <ActivityIndicator style={{ padding: 16 }} color={theme.textSecondary} />
              ) : null
            }
            refreshControl={<RefreshControl refreshing={c.refreshing} onRefresh={c.refresh} />}
          />
        )}

        <CommentComposer
          key={editTarget?.id ?? replyTarget?.id ?? 'new'}
          stickers={!editTarget}
          onSubmit={submitComposer}
          contextLabel={composerContext}
          onCancelContext={
            editTarget
              ? () => setEditTarget(null)
              : replyTarget
                ? () => setReplyTarget(null)
                : undefined
          }
          initialText={editTarget?.body ?? ''}
          postId={postId}
          autoFocus={!!(editTarget || replyTarget)}
        />
      </Animated.View>

      <ActionMenu
        visible={!!moreTarget}
        options={moreOptions()}
        onClose={() => setMoreTarget(null)}
      />
      <ActionMenu
        visible={!!reportTarget}
        title="Report this comment"
        options={[
          ...REPORT_REASONS.map((reason) => ({
            label: reason,
            onPress: async () => {
              const target = reportTarget;
              if (!target) return;
              try {
                await c.report(target, reason);
                setNotice('Thanks — this comment was reported.');
              } catch {
                setNotice("Couldn't submit the report.");
              }
            },
          })),
          { label: 'Review Community Guidelines', onPress: () => leave(() => router.push('/legal/guidelines')) },
        ]}
        onClose={() => setReportTarget(null)}
      />
        </View>
      </GestureHandlerRootView>
      {/* A <Modal> is its own native window, so the app-wide button can't reach here. */}
      <ReportFab />
    </Modal>
    </LeaveSheetContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20 },
  backdropWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  backdropOpen: { opacity: 1 },
  sheetOpen: { transform: [{ translateY: 0 }] },
  backdropPress: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    overflow: 'hidden',
  },
  header: { paddingTop: 8, paddingHorizontal: 16, paddingBottom: 8 },
  grabber: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 10 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  listContent: { paddingBottom: 12 },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
});
