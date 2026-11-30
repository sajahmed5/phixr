import { Text, TextInput, type TextInputProps, type TextProps } from 'react-native';

import { withBrandFont } from '@/lib/brand-font';

/**
 * `Text` / `TextInput` that use Phixr's font (Sora, #107) at the weight the style
 * asks for. Use these for app text; keep react-native's own only where a person
 * picked the font (editor text on photos) or for drawn artwork (word stickers).
 */
export function AppText({ style, ...rest }: TextProps) {
  return <Text style={withBrandFont(style)} {...rest} />;
}

export function AppTextInput({ style, ...rest }: TextInputProps & { ref?: React.Ref<TextInput> }) {
  return <TextInput style={withBrandFont(style)} {...rest} />;
}
