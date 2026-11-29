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
const PURPLE = '#8B5CF6';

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

  word('love-it', 'Love it', { w: 76, fill: PINK, ink: WHITE, round: true, fontSize: 14 }),
  word('must-try', 'Must try', { w: 82, fill: ORANGE, ink: WHITE, tilt: -3, fontSize: 13 }),
  word('obsessed', 'Obsessed', { w: 88, fill: INK, ink: YELLOW, round: true, fontSize: 13 }),
  word('no-way', 'No way!', { w: 78, fill: CREAM, ink: INK, tilt: 4, fontSize: 14 }),
  word('lol', 'LOL', { w: 56, fill: YELLOW, ink: INK, round: true }),
  word('same', 'Same', { w: 62, fill: GREEN, ink: WHITE, tilt: -4, fontSize: 14 }),
  word('iconic', 'Iconic', { w: 70, fill: INK, ink: ORANGE, round: true, fontSize: 14 }),
  word('slay', 'Slay', { w: 58, fill: PURPLE, ink: WHITE, tilt: 3 }),
  word('nailed-it', 'Nailed it', { w: 86, fill: ORANGE, ink: WHITE, round: true, fontSize: 13 }),
  word('weekend', 'Weekend', { w: 84, fill: CREAM, ink: INK, tilt: -3, fontSize: 13 }),
  word('bucket-list', 'Bucket list', { w: 94, fill: GREEN, ink: WHITE, round: true, fontSize: 12 }),
  word('throwback', 'Throwback', { w: 94, fill: YELLOW, ink: INK, tilt: 3, fontSize: 12 }),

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

  icon('thumbs-up', 'Thumbs up', ORANGE, () => (
    <G>
      <Path d="M27 30l5-10c3 0 4.5 2.5 4 5l-1 5h7c2 0 3.5 2 3 4l-2 10c-.4 2-2 3-4 3H27z" fill={WHITE} />
      <Rect x={19} y={30} width={6} height={17} rx={1.5} fill={WHITE} />
    </G>
  )),
  icon('smile', 'Smile', CREAM, () => (
    <G>
      <Circle cx={32} cy={32} r={15} fill={ORANGE} />
      <Circle cx={26.5} cy={29} r={2.2} fill={CREAM} />
      <Circle cx={37.5} cy={29} r={2.2} fill={CREAM} />
      <Path d="M25 36q7 7 14 0" fill="none" stroke={CREAM} strokeWidth={3} strokeLinecap="round" />
    </G>
  )),
  icon('crown-badge', 'Crown', ORANGE, () => (
    <Path d="M18 41l2-17 7 7 5-11 5 11 7-7 2 17z" fill={YELLOW} />
  )),
  icon('music', 'Music', CREAM, () => (
    <G>
      <Rect x={34} y={17} width={3} height={21} fill={ORANGE} />
      <Circle cx={30} cy={39} r={5.5} fill={ORANGE} />
      <Path d="M37 17q8 2 8 9-4-4-8-4z" fill={ORANGE} />
    </G>
  )),
  icon('sun', 'Sun', ORANGE, () => (
    <G>
      <Circle cx={32} cy={32} r={8} fill={YELLOW} />
      <Path
        d="M32 15v5M32 44v5M15 32h5M44 32h5M20 20l3.5 3.5M40.5 40.5l3.5 3.5M44 20l-3.5 3.5M23.5 40.5l-3.5 3.5"
        stroke={YELLOW}
        strokeWidth={3}
        strokeLinecap="round"
      />
    </G>
  )),
  icon('moon', 'Moon', INK, () => (
    <Path d="M37 17a15 15 0 1 0 9 25 12 12 0 1 1-9-25z" fill={YELLOW} />
  )),
  icon('pizza', 'Pizza', CREAM, () => (
    <G>
      <Path d="M18 23q14-8 28 0L32 49z" fill={YELLOW} />
      <Path d="M18 23q14-8 28 0" fill="none" stroke={ORANGE} strokeWidth={4} strokeLinecap="round" />
      <Circle cx={28} cy={29} r={2.6} fill={PINK} />
      <Circle cx={36} cy={30} r={2.6} fill={PINK} />
      <Circle cx={32} cy={38} r={2.4} fill={PINK} />
    </G>
  )),
  icon('gift', 'Gift', ORANGE, () => (
    <G>
      <Rect x={19} y={29} width={26} height={17} rx={2} fill={WHITE} />
      <Rect x={17} y={23} width={30} height={7} rx={2} fill={WHITE} />
      <Rect x={30} y={23} width={4} height={23} fill={PINK} />
      <Path d="M32 23c-3-6-10-6-9-1 1 3 6 2 9 1zM32 23c3-6 10-6 9-1-1 3-6 2-9 1z" fill={PINK} />
    </G>
  )),
  icon('plane', 'Plane', CREAM, () => (
    <G>
      <Path d="M15 31l33-13-9 29-8-9z" fill={ORANGE} />
      <Path d="M31 38l17-20" stroke={CREAM} strokeWidth={2} />
    </G>
  )),
  icon('paw', 'Paw', ORANGE, () => (
    <G>
      <Ellipse cx={32} cy={38} rx={8.5} ry={7} fill={WHITE} />
      <Circle cx={22.5} cy={29} r={3.6} fill={WHITE} />
      <Circle cx={28.5} cy={23} r={3.6} fill={WHITE} />
      <Circle cx={35.5} cy={23} r={3.6} fill={WHITE} />
      <Circle cx={41.5} cy={29} r={3.6} fill={WHITE} />
    </G>
  )),
  icon('bolt', 'Lightning', INK, () => <Path d="M35 13L21 35h9l-3 16 15-23h-9z" fill={YELLOW} />),
  icon('hundred', '100', CREAM, () => (
    <G>
      <SvgText x={32} y={37} fontSize={19} fontWeight="bold" fill={PINK} textAnchor="middle">
        100
      </SvgText>
      <Path d="M19 42h26M22 46.5h20" stroke={PINK} strokeWidth={2.5} strokeLinecap="round" />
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
  doodle('heart-line', 'Heart', [4, 8, 52, 48], [
    { d: 'M30 50C14 38 8 30 12 20c4-8 14-8 18 0 4-8 14-8 18 0 4 10-2 18-18 30z', color: PINK, width: 3.5 },
  ]),
  doodle('star-line', 'Star', [4, 2, 52, 52], [
    { d: 'M30 8l6 14 15 1-11 10 4 15-14-8-14 8 4-15-11-10 15-1z', color: YELLOW, width: 3.5 },
  ]),
  doodle('exclaim', 'Exclamation', [18, 2, 24, 56], [
    { d: 'M30 10v28', color: WHITE, width: 6 },
    { d: 'M30 48v0.1', color: WHITE, width: 7 },
  ]),
  doodle('question', 'Question', [12, 2, 40, 54], [
    { d: 'M20 20c0-8 6-12 11-12s11 4 11 10c0 8-11 9-11 17', color: WHITE, width: 5 },
    { d: 'M31 47v0.1', color: WHITE, width: 7 },
  ]),
  doodle('spiral', 'Spiral', [6, 4, 48, 48], [
    { d: 'M30 30c0-3 4-3 4 0 0 5-8 6-9 0-1-8 10-10 14-2 4 9-6 16-15 13-11-4-11-20 1-25', color: ORANGE, width: 3 },
  ]),
  doodle('zigzag', 'Zigzag', [2, 14, 56, 22], [
    { d: 'M8 30l8-10 8 10 8-10 8 10 8-10', color: WHITE, width: 4 },
  ]),
  doodle('sparkles', 'Sparkles', [8, 8, 44, 46], [
    { d: 'M20 14v14M13 21h14M40 30v12M34 36h12M24 40v8M20 44h8', color: YELLOW, width: 3 },
  ]),
  doodle('underline', 'Double underline', [0, 14, 60, 26], [
    { d: 'M6 22c16-4 32-4 48 0M10 32c14-3 28-3 40 0', color: ORANGE, width: 4 },
  ]),
  doodle('arrow-down', 'Curved arrow', [6, 4, 44, 50], [
    { d: 'M14 12c22 0 30 16 22 32m0 0l-8-4m8 4l3-9', color: WHITE, width: 4 },
  ]),
  doodle('cross', 'Cross', [6, 6, 36, 36], [
    { d: 'M14 14l20 20M34 14L14 34', color: PINK, width: 5 },
  ]),
  doodle('thought', 'Thought bubble', [2, 12, 56, 44], [
    { d: 'M18 36c-7 0-8-10-1-11 0-8 10-11 14-5 4-6 14-4 14 3 7 1 7 12-1 13z', color: WHITE, width: 3 },
    { ellipse: [13, 44, 2.6, 2.6, 0], color: WHITE, width: 2 },
    { ellipse: [8, 50, 1.6, 1.6, 0], color: WHITE, width: 2 },
  ]),
  doodle('notes', 'Music notes', [8, 6, 40, 44], [
    { d: 'M20 40V16l20-4v24', color: WHITE, width: 3 },
    { ellipse: [16, 40, 4.5, 3.2, -20], color: WHITE, width: 3 },
    { ellipse: [36, 36, 4.5, 3.2, -20], color: WHITE, width: 3 },
  ]),
];

const BY_ID = new Map(PHIXR_STICKERS.map((s) => [s.id, s]));
if (__DEV__ && BY_ID.size !== PHIXR_STICKERS.length) {
  // Two stickers sharing an id draw the same art — and a posted video would show the wrong one.
  console.warn('[stickers] duplicate sticker id in PHIXR_STICKERS');
}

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
