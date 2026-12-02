import { type StyleProp, type TextStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useTheme } from '@/hooks/use-theme';
import { useOpen } from '@/lib/leave-sheet';
import { AppText } from '@/components/ui/app-text';
import { splitMentions } from '@/lib/mentions';

/**
 * Body text with tappable @mentions: each @handle becomes an accent-coloured link
 * to that profile. Used for post captions and comment bodies. Plain text renders
 * exactly as before (single ThemedText).
 */
export function MentionText({
  children: text,
  type = 'default',
  style,
  numberOfLines,
}: {
  children: string;
  type?: React.ComponentProps<typeof ThemedText>['type'];
  style?: StyleProp<TextStyle>;
  numberOfLines?: number;
}) {
  const theme = useTheme();
  const open = useOpen();
  const parts = splitMentions(text);
  if (!parts.some((p) => p.handle)) {
    return (
      <ThemedText type={type} style={style} numberOfLines={numberOfLines}>
        {text}
      </ThemedText>
    );
  }
  return (
    <ThemedText type={type} style={style} numberOfLines={numberOfLines}>
      {parts.map((part, i) =>
        part.handle ? (
          <AppText
            key={i}
            style={{ color: theme.tint, fontWeight: '600' }}
            accessibilityRole="link"
            onPress={() => open(`/u/${part.handle}`)}>
            {part.text}
          </AppText>
        ) : (
          part.text
        ),
      )}
    </ThemedText>
  );
}
