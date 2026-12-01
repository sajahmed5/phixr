import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CommentStickerTray } from '@/components/comments/comment-sticker-tray';
import { TagSuggestions } from '@/components/comments/tag-suggestions';
import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { gifComment, stickerComment } from '@/lib/comment-media';
import { COMMENT_MAX_LENGTH } from '@/lib/comments';
import { insertMention, mentionAtCursor } from '@/lib/mentions';
import { useTheme } from '@/hooks/use-theme';
import { AppTextInput } from '@/components/ui/app-text';
import { useConfirmEmail } from '@/lib/confirm-email';

type ComposerProps = {
  onSubmit: (text: string) => void | Promise<void>;
  /** Banner shown above the input; e.g. reply target or edit mode. */
  contextLabel?: string | null;
  onCancelContext?: () => void;
  initialText?: string;
  autoFocus?: boolean;
  /** Sticker / GIF tray (off while editing: a text comment can't turn into a sticker). */
  stickers?: boolean;
  /** The post being commented on: people to tag after "@" are only those who can see it. */
  postId?: string | null;
};

const COUNTER_SHOWS_AT = COMMENT_MAX_LENGTH - 100;

export function CommentComposer({
  onSubmit,
  contextLabel,
  onCancelContext,
  initialText = '',
  autoFocus,
  stickers = true,
  postId,
}: ComposerProps) {
  const theme = useTheme();
  // The sheet remounts this composer (keyed by mode) when switching to reply/edit,
  // so the initial text is picked up here without a syncing effect.
  const [text, setText] = useState(initialText);
  // Where the cursor is, to spot an "@word" being typed. `placeCursor` moves it once,
  // after a tag is put in, then the box goes back to handling the cursor itself.
  const [cursor, setCursor] = useState(initialText.length);
  const [placeCursor, setPlaceCursor] = useState<{ start: number; end: number } | undefined>();
  const mention = mentionAtCursor(text, cursor);

  function changeText(next: string) {
    // Typing at the end: the cursor follows straight away, so the list doesn't lag a letter.
    setCursor((c) => (c >= text.length ? next.length : c));
    setText(next);
  }

  function pickTag(handle: string) {
    if (!mention) return;
    const r = insertMention(text, mention, handle);
    setText(r.text.slice(0, COMMENT_MAX_LENGTH + 20));
    setCursor(r.cursor);
    setPlaceCursor({ start: r.cursor, end: r.cursor });
  }

  // Part 12E: saved quick replies, insertable with one tap. The Part 5
  // duplicate rules still apply server-side, so pasted replies earn ~nothing.
  const [quickReplies, setQuickReplies] = useState<{ id: string; shortcut: string; body: string }[]>([]);
  useEffect(() => {
    void import('@/lib/showcase').then(({ getQuickReplies }) =>
      getQuickReplies().then(setQuickReplies).catch(() => {}),
    );
  }, []);
  const [submitting, setSubmitting] = useState(false);

  const { ask } = useConfirmEmail();
  const trimmed = text.trim();
  const overLimit = text.length > COMMENT_MAX_LENGTH;
  const canSend = trimmed.length > 0 && !overLimit && !submitting;

  // A Phixr sticker or GIF goes out on its own, straight away (reports #104/#105).
  async function sendCode(code: string) {
    if (submitting || ask('over')) return;
    setSubmitting(true);
    try {
      await onSubmit(code);
    } finally {
      setSubmitting(false);
    }
  }

  async function send() {
    if (!canSend || ask('over')) return;
    setSubmitting(true);
    try {
      await onSubmit(text);
      setText('');
      setCursor(0);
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

      {mention ? (
        <TagSuggestions query={mention.query} postId={postId} onPick={pickTag} />
      ) : stickers ? (
        <CommentStickerTray
          onSticker={(g) => void sendCode(stickerComment(g))}
          onGif={(g) => void sendCode(gifComment(g))}
          onEmoji={(e) => changeText((text + e).slice(0, COMMENT_MAX_LENGTH))}
        />
      ) : null}
      {quickReplies.length > 0 && !text ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 12, paddingBottom: 6 }}>
          {quickReplies.slice(0, 4).map((q) => (
            <Pressable
              key={q.id}
              accessibilityRole="button"
              onPress={() => changeText(q.body.slice(0, COMMENT_MAX_LENGTH))}
              style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: '#8884', borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 }}>
              <ThemedText type="small">⚡ {q.shortcut}</ThemedText>
            </Pressable>
          ))}
        </View>
      ) : null}


      <View style={styles.row}>
        <AppTextInput
          value={text}
          onChangeText={changeText}
          selection={placeCursor}
          onSelectionChange={(e) => {
            setCursor(e.nativeEvent.selection.end);
            if (placeCursor) setPlaceCursor(undefined);
          }}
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
