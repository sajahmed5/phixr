import { Image } from 'expo-image';
import { Platform } from 'react-native';

import { getClientSettings, settingNumber } from '@/lib/settings';
import { supabase } from '@/lib/supabase';
import type { DeckCard } from '@/lib/deck';
import { LONG_VIDEO_SECONDS } from '@/lib/video-trim';

const MEDIA_BUCKET = 'media';
const SIGNED_URL_TTL = 60 * 60 * 2; // 2 hours — comfortably longer than a deck session
/** sign_media refuses batches over 300 keys; stay under it and sign in chunks. */
const SIGN_BATCH = 300;

/**
 * A post's media_url / thumbnail_url is an object KEY in the private `media` bucket
 * (set by the upload pipeline). Seed/legacy rows may instead hold a full http URL.
 * This tells them apart so we only sign the ones that need it.
 */
export function isStoragePath(value: string): boolean {
  return !!value && !/^https?:\/\//i.test(value) && !value.startsWith('data:');
}

/**
 * Batch-sign object keys. Returns a key→signed-URL map; unreadable keys are omitted.
 *
 * With the server's `media_cdn_enabled` switch on, keys already copied to Cloudflare R2
 * get links on media.phixrcdn.com (sign_media: same visibility rules, 24h links, no
 * download fees). Anything else — not copied yet, or R2 switched off — is signed by
 * Supabase Storage exactly as before, so nothing breaks mid-move.
 */
export async function signMediaPaths(paths: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const now = Date.now();
  const unique = [...new Set(paths.filter(isStoragePath))].filter((k) => {
    // Reports 137–140: links signed earlier this session are reused, so coming back to a
    // screen skips a trip to the server and its pictures come straight off the phone.
    const hit = signedCache.get(k);
    if (hit && hit.until - now > REUSE_MARGIN_MS) {
      map.set(k, hit.url);
      return false;
    }
    return true;
  });
  if (unique.length === 0) return map;
  const fresh = new Map<string, string>();

  if (await mediaCdnEnabled()) {
    // sign_media raises on more than 300 keys (and the error was previously swallowed,
    // silently routing whole grids to billed Supabase Storage) — chunk instead.
    for (let i = 0; i < unique.length; i += SIGN_BATCH) {
      const { data, error } = await supabase.rpc('sign_media', { _keys: unique.slice(i, i + SIGN_BATCH) });
      if (error) break; // fall through to Supabase signing for the rest
      for (const row of (data ?? []) as { key: string; url: string }[]) {
        if (row.key && row.url) fresh.set(row.key, row.url);
      }
    }
  }

  const rest = unique.filter((k) => !fresh.has(k));
  if (rest.length > 0) {
    const { data, error } = await supabase.storage
      .from(MEDIA_BUCKET)
      .createSignedUrls(rest, SIGNED_URL_TTL);
    if (!error && data) {
      for (const row of data) {
        if (row.signedUrl && row.path) fresh.set(row.path, row.signedUrl);
      }
    }
  }
  for (const [k, url] of fresh) {
    map.set(k, url);
    signedCache.set(k, { url, until: linkExpiry(url, now) });
  }
  trimSignedCache();
  return map;
}

/** Signed links handed out this session, by bucket key. */
const signedCache = new Map<string, { url: string; until: number }>();
/** Reuse a link only while it has at least this long left. */
const REUSE_MARGIN_MS = 15 * 60 * 1000;
const SIGNED_CACHE_MAX = 3000;

/** When a signed link stops working: R2 links carry it (?e=, seconds); Supabase's last SIGNED_URL_TTL. */
export function linkExpiry(url: string, now = Date.now()): number {
  const m = url.match(/[?&]e=(\d+)/);
  if (m && /^https:\/\/media\.phixrcdn\.com\//.test(url)) return Number(m[1]) * 1000;
  return now + SIGNED_URL_TTL * 1000;
}

function trimSignedCache() {
  if (signedCache.size <= SIGNED_CACHE_MAX) return;
  // Oldest first (a Map keeps insertion order).
  for (const k of signedCache.keys()) {
    signedCache.delete(k);
    if (signedCache.size <= SIGNED_CACHE_MAX) break;
  }
}

/** Forget every signed link (on sign-out / switching account). */
export function clearSignedLinks(): void {
  signedCache.clear();
}

async function mediaCdnEnabled(): Promise<boolean> {
  try {
    return settingNumber(await getClientSettings(), 'media_cdn_enabled', 0) >= 1;
  } catch {
    return false;
  }
}

/**
 * Resolve a deck batch's media for display: sign any storage-key media_url /
 * thumbnail_url in one round-trip, leaving already-absolute URLs untouched. RLS on
 * the bucket mirrors post visibility, so signing only succeeds for media the caller
 * is allowed to see.
 */
export async function resolveDeckMedia(cards: DeckCard[]): Promise<DeckCard[]> {
  if (cards.length === 0) return cards;
  const paths: string[] = [];
  for (const c of cards) {
    if (isStoragePath(c.media_url)) paths.push(c.media_url);
    if (isStoragePath(c.thumbnail_url)) paths.push(c.thumbnail_url);
  }
  // Signing the covers and loading the carousel extras are independent — run them
  // together so carousels cost no extra latency on the deck's critical path.
  const [signed, extrasMap, lengths] = await Promise.all([
    paths.length ? signMediaPaths(paths) : Promise.resolve(new Map<string, string>()),
    carouselExtras(cards.map((c) => c.id)),
    videoLengths(cards.filter((c) => c.media_type === 'video').map((c) => c.id)),
  ]);
  return cards.map((c) => {
    const media_url = signed.get(c.media_url) ?? c.media_url;
    const extras = extrasMap.get(c.id);
    return {
      ...c,
      media_url,
      thumbnail_url: signed.get(c.thumbnail_url) ?? c.thumbnail_url,
      media_count: 1 + (extras?.length ?? 0),
      duration_seconds: lengths.get(c.id) ?? c.duration_seconds ?? null,
      // Cover first, then the extras in position order — what the deck pages through.
      carousel: extras?.length
        ? [{ media_url, media_type: c.media_type }, ...extras]
        : undefined,
    };
  });
}

// .../storage/v1/object/sign/media/<path>?token=...  (Supabase Storage)
// https://media.phixrcdn.com/m/<path>?e=...&s=...    (Cloudflare R2)
const SIGNED_MEDIA_RE = /(?:\/storage\/v1\/object\/sign\/media\/|^https:\/\/media\.phixrcdn\.com\/m\/)([^?]+)/;

/** The bucket path behind a signed media URL (or the value unchanged if it isn't one). */
export function storagePathFromUrl(url: string): string {
  const m = url.match(SIGNED_MEDIA_RE);
  if (!m) return url;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/**
 * Sign only a batch's grid thumbnails. For thumbnail-only screens (search, discover,
 * tag grids): resolveDeckMedia would also sign every full-bleed media_url and fetch +
 * sign all carousel extras — none of which a grid renders.
 */
export async function resolveThumbMedia<T extends { thumbnail_url: string }>(rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const signed = await signMediaPaths(rows.map((r) => r.thumbnail_url));
  return rows.map((r) => ({ ...r, thumbnail_url: signed.get(r.thumbnail_url) ?? r.thumbnail_url }));
}

/**
 * expo-image source for (possibly signed) media. The cache key is the stable bucket
 * path, not the signed URL: signature tokens rotate on every re-sign (Supabase) or
 * every hour (R2), and without a fixed key each rotation busts the disk cache and
 * re-downloads bytes the phone already has. For non-signed URLs the key equals the
 * URL, which is expo-image's default behaviour.
 */
export function mediaSource(uri: string | null | undefined): { uri: string; cacheKey: string } | undefined {
  if (!uri) return undefined;
  return { uri, cacheKey: storagePathFromUrl(uri) };
}

/**
 * Warm an image into the disk cache under its stable bucket-path key. Native
 * Image.prefetch can't take a cacheKey — it stores under the signed URL, which the
 * cacheKey'd <Image> never looks up, so it would download every image twice. loadAsync
 * honours the source's cacheKey; the decoded bitmap it returns is released at once
 * (only the disk copy is wanted). Skips the download when the key is already on disk.
 * Web has no keyed cache (the browser HTTP cache is by URL), so it keeps Image.prefetch.
 */
export async function prefetchImage(uri: string): Promise<void> {
  const source = mediaSource(uri);
  if (!source) return;
  try {
    if (Platform.OS === 'web') {
      await Image.prefetch(uri);
      return;
    }
    if (await Image.getCachePathAsync(source.cacheKey)) return; // already on disk
    const ref = await Image.loadAsync(source);
    ref.release();
  } catch {
    // Prefetch is best-effort; the render path will fetch on demand.
  }
}

/**
 * Fresh links for cards whose signed URLs may have expired — e.g. a deck saved on the
 * phone and reopened hours later. Same signing (and the same visibility rules) as a
 * normal batch.
 */
export async function resignDeckMedia(cards: DeckCard[]): Promise<DeckCard[]> {
  return resolveDeckMedia(
    cards.map((c) => ({
      ...c,
      media_url: storagePathFromUrl(c.media_url),
      thumbnail_url: storagePathFromUrl(c.thumbnail_url),
      carousel: undefined,
      media_count: undefined,
    })),
  );
}

/** Videos longer than Home plays. Never throws: without it a card just has no badge. */
async function videoLengths(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const { data } = await supabase
    .from('posts')
    .select('id, duration_seconds')
    .in('id', ids)
    .gt('duration_seconds', LONG_VIDEO_SECONDS);
  for (const r of (data ?? []) as { id: string; duration_seconds: number }[]) out.set(r.id, Number(r.duration_seconds));
  return out;
}

type CarouselItem = { media_url: string; media_type: 'image' | 'video' };

/**
 * The extra (position >= 1) media for each post, signed and in order. Never throws —
 * if the query fails the cards simply render as single-media rather than failing.
 */
async function carouselExtras(ids: string[]): Promise<Map<string, CarouselItem[]>> {
  const out = new Map<string, CarouselItem[]>();
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from('post_media')
    .select('post_id, position, media_url, media_type')
    .in('post_id', ids)
    .order('position', { ascending: true });
  if (error || !data) return out;
  const rows = data as { post_id: string; media_url: string; media_type: 'image' | 'video' }[];
  if (rows.length === 0) return out;
  const signed = await signMediaPaths(rows.map((r) => r.media_url).filter(isStoragePath));
  for (const r of rows) {
    const list = out.get(r.post_id) ?? [];
    list.push({ media_url: signed.get(r.media_url) ?? r.media_url, media_type: r.media_type });
    out.set(r.post_id, list);
  }
  return out;
}
