import {
  Sora_400Regular,
  Sora_500Medium,
  Sora_600SemiBold,
  Sora_700Bold,
  Sora_800ExtraBold,
} from '@expo-google-fonts/sora';
import { StyleSheet, type StyleProp, type TextStyle } from 'react-native';

/**
 * Phixr's own typeface (report #107, Saj 2026-11-30: option F, Sora). Each weight is
 * its own font file, so a text's fontWeight picks the matching file here — custom
 * fonts don't switch weight on their own (Android would fake-bold one file instead).
 *
 * Not applied to text people place on photos in the editor (they pick a font) or
 * to Phixr's word stickers (they're drawn artwork).
 */
export const BRAND_FONT_ASSETS = {
  Sora_400Regular,
  Sora_500Medium,
  Sora_600SemiBold,
  Sora_700Bold,
  Sora_800ExtraBold,
};

export function brandFontFamily(weight: TextStyle['fontWeight'] | undefined): string {
  const w =
    weight === 'bold'
      ? 700
      : weight === 'normal' || weight == null
        ? 400
        : typeof weight === 'number'
          ? weight
          : Number(weight) || 400;
  if (w >= 800) return 'Sora_800ExtraBold';
  if (w >= 700) return 'Sora_700Bold';
  if (w >= 600) return 'Sora_600SemiBold';
  if (w >= 500) return 'Sora_500Medium';
  return 'Sora_400Regular';
}

/**
 * The style with Sora at the right weight added — unless the style already names a
 * font (monospace code, a font the person chose). The weight then lives in the
 * file, so fontWeight is reset to stop the system faking a heavier one.
 */
export function withBrandFont(style: StyleProp<TextStyle>, fallbackWeight?: TextStyle['fontWeight']) {
  const flat = StyleSheet.flatten(style) ?? {};
  if (flat.fontFamily) return style;
  return [style, { fontFamily: brandFontFamily(flat.fontWeight ?? fallbackWeight), fontWeight: 'normal' as const }];
}
