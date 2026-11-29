import { isPhixrSticker } from '@/components/stickers/phixr-stickers';
import type { Gif } from '@/lib/giphy';
import { isGiphyUrl } from '@/lib/video-overlays';

/**
 * Sticker / GIF comments (reports #104/#105). Stored in comments.body as ONE tagged
 * code, checked server-side by add_comment (migration 20261129150000):
 *   ::sticker:phixr:<id>::           a Phixr sticker
 *   ::gif:<aspect>:<giphy url>::     a GIPHY GIF, aspect = width / height
 * Anything that doesn't parse to a known sticker / GIPHY url renders as plain text.
 */
export type CommentMedia =
  { kind: 'sticker'; glyph: string } | { kind: 'gif'; url: string; aspect: number };

export function stickerComment(glyph: string): string {
  return `::sticker:${glyph}::`;
}

export function gifComment(gif: Gif): string {
  const aspect = Math.round((gif.width / gif.height) * 10000) / 10000;
  return `::gif:${aspect}:${gif.url}::`;
}

export function parseCommentMedia(body: string | null | undefined): CommentMedia | null {
  if (!body || !body.startsWith('::') || !body.endsWith('::')) return null;
  const sticker = /^::sticker:(phixr:[a-z0-9-]{1,40})::$/.exec(body);
  if (sticker) return isPhixrSticker(sticker[1]) ? { kind: 'sticker', glyph: sticker[1] } : null;
  const gif = /^::gif:([0-9]{1,2}(?:\.[0-9]{1,6})?):(https:\/\/\S+)::$/.exec(body);
  if (gif) {
    const aspect = Number(gif[1]);
    if (!isGiphyUrl(gif[2]) || !(aspect > 0.1 && aspect < 10)) return null;
    return { kind: 'gif', url: gif[2], aspect };
  }
  return null;
}

/** Short text for places that can only show text (previews, accessibility). */
export function commentPreviewText(body: string | null | undefined): string {
  const m = parseCommentMedia(body);
  if (!m) return body ?? '';
  return m.kind === 'gif' ? 'GIF' : 'Sticker';
}
