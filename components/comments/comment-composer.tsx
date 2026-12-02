import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CommentStickerTray } from '@/components/comments/comment-sticker-tray';
import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { gifComment, stickerComment } from '@/lib/comment-media';
import { COMMENT_MAX_LENGTH } from '@/lib/comments';
import { useTheme } from '@/hooks/use-theme';
import { AppTextInput } from '@/components/ui/app-text';

type ComposerProps = {
  onSubmit: (text: string) => void | Promise<void>;
  /** Banner shown above the input; e.g. reply target or edit mode. */
  contextLabel?: string | null;
  onCancelContext?: () => void;
  initialText?: string;
  autoFocus?: boolean;
  /** Sticker / GIF tray (off while editing: a text comment can't turn into a sticker). */
  stickers?: boolean;
};

const COUNTER_SHOWS_AT = COMMENT_MAX_LENGTH - 100;

export function CommentComposer({
  onSubmit,
  contextLabel,
  onCancelContext,
  initialText = '',
  autoFocus,
  stickers = true,
}: ComposerProps) {
  const theme = useTheme();
  // The sheet remounts this composer (keyed by mode) when switching to reply/edit,
  // so the initial text is picked up here without a syncing effect.
  const [text, setText] = useState(initialText);
  // Part 12E: saved quick replies, insertable with one tap. The Part 5
  // duplicate rules still apply server-side, so pasted replies earn ~nothing.
  const [quickReplies, setQuickReplies] = useState<{ id: string; shortcut: string; body: string }[]>([]);
  useEffect(() => {
    void import('@/lib/showcase').then(({ getQuickReplies }) =>
      getQuickReplies().then(setQuickReplies).catch(() => {}),
    );
  }, []);
  const [submitting, setSubmitting] = useState(false);

  const trimmed = text.trim();
  const overLimit = text.length > COMMENT_MAX_LENGTH;
  const canSend = trimmed.length > 0 && !overLimit && !submitting;

  // A Phixr sticker or GIF goes out on its own, straight away (reports #104/#105).
  async function sendCode(code: string) {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(code);
    } finally {
      setSubmitting(false);
    }
  }

  async function send() {
    if (!canSend) return;
    setSubmitting(true);
    try {
      await onSubmit(text);
      setText('');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <View
      style={[styles.wrap, { borderTopColor: theme.border, backgroundColor: theme.background }]}>
      {contextLabel ? (
        <View style={styles.context}>
          <ThemedText type="small" themeColor="textSecondary" style={styles.contextText}>
            {contextLabel}
          </ThemedText>
          {onCancelContext ? (
            <Pressable accessibilityLabel="Cancel" onPress={onCancelContext} hitSlop={8}>
              <Ionicons name="close" size={16} color={theme.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {stickers ? (
        <CommentStickerTray
          onSticker={(g) => void sendCode(stickerComment(g))}
          onGif={(g) => void sendCode(gifComment(g))}
          onEmoji={(e) => setText((t) => (t + e).slice(0, COMMENT_MAX_LENGTH))}
        />
      ) : null}
      {quickReplies.length > 0 && !text ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 12, paddingBottom: 6 }}>
          {quickReplies.slice(0, 4).map((q) => (
            <Pressable
              key={q.id}
              accessibilityRole="button"
              onPress={() => setText(q.body.slice(0, COMMENT_MAX_LENGTH))}
              style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: '#8884', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 }}>
              <ThemedText type="small">⚡ {q.shortcut}</ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}


      <View style={styles.row}>
        <AppTextInput
          value={text}
          onChangeText={setText}
          placeholder="Add a comment…"
          // Typed by hand: no email or contact suggestions above the keyboard. A tapped
          // suggestion is how a login email ended up as a public comment.
          autoComplete="off"
          textContentType="none"
          placeholderTextColor={theme.textSecondary}
          multiline
          autoFocus={autoFocus}
          style={[styles.input, { color: theme.text, backgroundColor: theme.backgroundElement }]}
          maxLength={COMMENT_MAX_LENGTH + 20}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send comment"
          accessibilityState={{ disabled: !canSend }}
          disabled={!canSend}
          onPress={send}
          style={({ pressed }) => [
            styles.send,
            { backgroundColor: canSend ? BRAND.accent : theme.backgroundSelected },
            pressed && canSend ? { opacity: 0.85 } : null,
          ]}>
          <Ionicons name="arrow-up" size={20} color={canSend ? '#fff' : theme.textSecondary} />
        </Pressable>
      </View>

      {text.length >= COUNTER_SHOWS_AT ? (
        <ThemedText
          type="small"
          style={[styles.counter, { color: overLimit ? theme.danger : theme.textSecondary }]}>
          {text.length}/{COMMENT_MAX_LENGTH}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  context: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  contextText: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
  },
  send: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  counter: { alignSelf: 'flex-end', paddingRight: 6 },
});
