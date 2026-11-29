import type { ReactNode } from 'react';
import { Text } from 'react-native';
import Svg, { Circle, Ellipse, G, Path, Rect, Text as SvgText } from 'react-native-svg';

/**
 * Phixr's own sticker set (approved by Saj 2026-11-29): 8 word stickers, 8 brand icons and
 * 8 hand-drawn doodles, drawn as vectors so they stay sharp at any size. They sit beside
 * the emoji in the editor's sticker tray.
 *
 * A sticker layer stores its glyph in `emoji`: an emoji character, or `phixr:<id>` for one
 * of these. Photos burn the sticker into the exported image (the editor view is
 * snapshotted), videos store the id and draw it at playback (VideoOverlays).
 *
 * Sizing: a sticker drawn at "font size" f is scaled by f / 48 from its viewBox, so the
 * three sets keep their relative sizes and line up with emoji of the same font size.
 */

export type StickerSet = 'words' | 'icons' | 'doodles';

type StickerDef = {
  id: string;
  set: StickerSet;
  label: string;
  /** viewBox: x, y, width, height */
  vb: [number, number, number, number];
  art: () => ReactNode;
};

const ORANGE = '#FF7A1A';
const CREAM = '#FFF4E8';
const INK = '#1F1A17';
const YELLOW = '#FFD23F';
const PINK = '#E94B6A';
const GREEN = '#6BCB77';
const WHITE = '#FFFFFF';

// ---- words -----------------------------------------------------------------
// A label on a pill (round) or tag (square), with a white die-cut edge.
function word(
  id: string,
  text: string,
  opts: { w: number; fill: string; ink: string; round?: boolean; tilt?: number; fontSize?: number },
): StickerDef {
  const h = 34;
  const pad = 8;
  const r = opts.round ? h / 2 : 6;
  const cx = opts.w / 2;
  const cy = h / 2;
  return {
    id: `phixr:${id}`,
    set: 'words',
    label: text,
    vb: [-pad, -pad, opts.w + pad * 2, h + pad * 2],
    art: () => (
      <G rotation={opts.tilt ?? 0} origin={`${cx}, ${cy}`}>
        <Rect x={-3} y={-3} width={opts.w + 6} height={h + 6} rx={r + 3} fill={WHITE} />
        <Rect x={0} y={0} width={opts.w} height={h} rx={r} fill={opts.fill} />
        <SvgText
          x={cx}
          y={cy + (opts.fontSize ?? 15) * 0.35}
          fontSize={opts.fontSize ?? 15}
          fontWeight="bold"
          fill={opts.ink}
          textAnchor="middle">
          {text}
        </SvgText>
      </G>
    ),
  };
}

// ---- icons -----------------------------------------------------------------
// A disc with a white die-cut ring; the glyph is drawn in a 64×64 box centred on 32,32.
function icon(id: string, label: string, disc: string, glyph: () => ReactNode): StickerDef {
  return {
    id: `phixr:${id}`,
    set: 'icons',
    label,
    vb: [0, 0, 64, 64],
    art: () => (
      <G>
        <Circle cx={32} cy={32} r={31} fill={WHITE} />
        <Circle cx={32} cy={32} r={28} fill={disc} />
        {glyph()}
      </G>
    ),
  };
}

// ---- doodles ---------------------------------------------------------------
// Hand-drawn strokes. Each stroke is drawn twice: a wider halo underneath (dark for white
// ink, white for coloured ink) so it reads on any photo, then the ink itself.
type Stroke =
  | { d: string; color: string; width: number }
  | { ellipse: [number, number, number, number, number]; color: string; width: number };

function doodle(
  id: string,
  label: string,
  vb: [number, number, number, number],
  strokes: Stroke[],
  extra?: () => ReactNode,
): StickerDef {
  const halo = (c: string) => (c === WHITE ? 'rgba(0,0,0,0.28)' : WHITE);
  const draw = (s: Stroke, i: number, under: boolean) => {
    const stroke = under ? halo(s.color) : s.color;
    const width = under ? s.width + 4 : s.width;
    if ('d' in s) {
      return (
        <Path
          key={`${under ? 'u' : 'o'}${i}`}
          d={s.d}
          fill="none"
          stroke={stroke}
          strokeWidth={width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    const [cx, cy, rx, ry, rot] = s.ellipse;
    return (
      <Ellipse
        key={`${under ? 'u' : 'o'}${i}`}
        cx={cx}
        cy={cy}
        rx={rx}
        ry={ry}
        rotation={rot}
        origin={`${cx}, ${cy}`}
        fill="none"
        stroke={stroke}
        strokeWidth={width}
      />
    );
  };
  return {
    id: `phixr:${id}`,
    set: 'doodles',
    label,
    vb,
    art: () => (
      <G>
        {strokes.map((s, i) => draw(s, i, true))}
        {strokes.map((s, i) => draw(s, i, false))}
        {extra?.()}
      </G>
    ),
  };
}

export const PHIXR_STICKERS: StickerDef[] = [
  // Words
  word('yum', 'Yum!', { w: 66, fill: ORANGE, ink: WHITE, round: true }),
  word('omg', 'OMG', { w: 66, fill: CREAM, ink: INK, tilt: -5 }),
  word('hot-take', 'Hot take', { w: 74, fill: INK, ink: ORANGE, round: true, fontSize: 13 }),
  word('vibes', 'Vibes', { w: 70, fill: YELLOW, ink: INK, tilt: 4, fontSize: 14 }),
  word('swipe-right', 'Swipe right', { w: 88, fill: ORANGE, ink: WHITE, round: true, fontSize: 12 }),
  word('hidden-gem', 'Hidden gem', { w: 84, fill: CREAM, ink: INK, tilt: -4, fontSize: 12 }),
  word('ten', '10/10', { w: 56, fill: PINK, ink: WHITE, round: true, fontSize: 14 }),
  word('mood', 'Mood', { w: 58, fill: GREEN, ink: WHITE, tilt: 5, fontSize: 14 }),

  // Icons
  icon('heart', 'Heart', ORANGE, () => (
    <Path d="M20 32c0-7 5-11 9-11 3 0 4 2 5 4 1-2 2-4 5-4 4 0 9 4 9 11 0 9-14 16-14 16s-14-7-14-16z" fill={WHITE} />
  )),
  icon('flame', 'Flame', CREAM, () => (
    <Path d="M32 12c8 9 12 15 12 22a12 12 0 0 1-24 0c0-4 2-8 5-11 0 5 2 7 4 7-1-6 1-12 3-18z" fill={ORANGE} />
  )),
  icon('star', 'Star', ORANGE, () => (
    <Path d="M32 14l5 11 12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1z" fill={YELLOW} />
  )),
  icon('pin', 'Pin', CREAM, () => (
    <G>
      <Path d="M32 14a12 12 0 0 1 12 12c0 9-12 22-12 22s-12-13-12-22a12 12 0 0 1 12-12z" fill={ORANGE} />
      <Circle cx={32} cy={26} r={4} fill={CREAM} />
    </G>
  )),
  icon('camera', 'Camera', ORANGE, () => (
    <G>
      <Rect x={16} y={22} width={32} height={22} rx={5} fill={WHITE} />
      <Circle cx={32} cy={33} r={6} fill={ORANGE} />
      <Rect x={25} y={18} width={12} height={6} rx={2} fill={WHITE} />
    </G>
  )),
  icon('coffee', 'Coffee', CREAM, () => (
    <G>
      <Path d="M18 24h22v12a10 10 0 0 1-10 10h-2a10 10 0 0 1-10-10z" fill={ORANGE} />
      <Path d="M40 27h4a4 4 0 0 1 0 8h-4" fill="none" stroke={ORANGE} strokeWidth={3} />
      <Path d="M24 16c0-3 3-3 3-6M32 16c0-3 3-3 3-6" fill="none" stroke={ORANGE} strokeWidth={2} />
    </G>
  )),
  icon('sparkle', 'Sparkle', ORANGE, () => (
    <G>
      <Path d="M32 16l3 11 11 3-11 3-3 11-3-11-11-3 11-3z" fill={WHITE} />
      <Path d="M47 14l1 4 4 1-4 1-1 4-1-4-4-1 4-1z" fill={YELLOW} />
    </G>
  )),
  icon('cards', 'Swipe cards', CREAM, () => (
    <G>
      <Rect x={20} y={16} width={18} height={26} rx={3} fill={ORANGE} rotation={-12} origin="29, 29" />
      <Rect x={26} y={20} width={18} height={26} rx={3} fill={INK} rotation={10} origin="35, 33" />
    </G>
  )),

  // Doodles
  doodle('arrow', 'Arrow', [36, 262, 66, 46], [
    { d: 'M44 300c20-4 36-14 50-30m0 0l-12 2m12-2l-1 12', color: WHITE, width: 4 },
  ]),
  doodle('circle', 'Circle', [112, 258, 76, 56], [
    { ellipse: [150, 286, 30, 20, -8], color: ORANGE, width: 4 },
    { d: 'M122 280c8-14 44-18 58-4', color: ORANGE, width: 3 },
  ]),
  doodle('squiggle', 'Squiggle', [194, 282, 72, 24], [
    { d: 'M200 296c10-6 20 4 30-2s20 4 30-2', color: WHITE, width: 4 },
  ]),
  doodle('burst', 'Burst', [272, 256, 60, 60], [
    { d: 'M302 262l5 14 14-6-6 14 14 5-14 5 6 14-14-6-5 14-5-14-14 6 6-14-14-5 14-5-6-14 14 6z', color: YELLOW, width: 3 },
  ]),
  doodle(
    'wow',
    'Wow bubble',
    [338, 258, 86, 60],
    [{ d: 'M352 266h56a8 8 0 0 1 8 8v18a8 8 0 0 1-8 8h-34l-12 10 2-10h-12a8 8 0 0 1-8-8v-18a8 8 0 0 1 8-8z', color: WHITE, width: 3.5 }],
    () => (
      <SvgText x={380} y={289} fontSize={14} fontWeight="bold" fill={WHITE} stroke="rgba(0,0,0,0.28)" strokeWidth={0.6} textAnchor="middle">
        wow
      </SvgText>
    ),
  ),
  doodle('crown', 'Crown', [430, 262, 56, 44], [
    { d: 'M436 300l4-26 12 14 12-20 12 20 12-14 4 26z', color: YELLOW, width: 3.5 },
  ]),
  doodle('shades', 'Sunglasses', [506, 274, 76, 30], [
    { d: 'M512 282h18l4 6h12l4-6h18M516 282c0 12 4 16 12 16s10-4 10-16M554 282c0 12 2 16 10 16s12-4 12-16', color: WHITE, width: 3.5 },
  ]),
  doodle('rainbow', 'Rainbow', [590, 268, 64, 40], [
    { d: 'M596 302a26 26 0 0 1 52 0', color: PINK, width: 4 },
    { d: 'M603 302a19 19 0 0 1 38 0', color: YELLOW, width: 4 },
    { d: 'M610 302a12 12 0 0 1 24 0', color: GREEN, width: 4 },
  ]),
];

const BY_ID = new Map(PHIXR_STICKERS.map((s) => [s.id, s]));

export function isPhixrSticker(glyph: string): boolean {
  return BY_ID.has(glyph);
}

/** Size a sticker drawn at font size `size` would take up (px). */
export function stickerBox(glyph: string, size: number): { width: number; height: number } | null {
  const def = BY_ID.get(glyph);
  if (!def) return null;
  const s = size / 48;
  return { width: def.vb[2] * s, height: def.vb[3] * s };
}

/**
 * Draws a sticker glyph: a Phixr sticker (`phixr:<id>`) as vector art, anything else as an
 * emoji. An unknown `phixr:` id (from a newer app version) draws nothing rather than
 * showing its id as text.
 */
export function StickerGlyph({ glyph, size }: { glyph: string; size: number }) {
  const def = BY_ID.get(glyph);
  if (!def) {
    if (glyph.startsWith('phixr:')) return null;
    return <Text style={{ fontSize: size }}>{glyph}</Text>;
  }
  const s = size / 48;
  const [x, y, w, h] = def.vb;
  return (
    <Svg width={w * s} height={h * s} viewBox={`${x} ${y} ${w} ${h}`}>
      {def.art()}
    </Svg>
  );
}

export const STICKER_TABS: { key: StickerSet | 'emoji'; label: string }[] = [
  { key: 'words', label: 'Words' },
  { key: 'icons', label: 'Icons' },
  { key: 'doodles', label: 'Doodles' },
  { key: 'emoji', label: 'Emoji' },
];
