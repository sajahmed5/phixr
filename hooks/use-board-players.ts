/* eslint-disable react-hooks/immutability, react-hooks/set-state-in-effect --
   expo-video's player is a mutable controller by design, and loading one is a side effect. */
import { useVideoPlayer, type VideoPlayer } from 'expo-video';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import type { DeckCard } from '@/lib/deck';
import { cachedVideoUri } from '@/lib/video-cache';
import { LONG_VIDEO_SECONDS } from '@/lib/video-trim';

/**
 * Android shows a player in one place only, so there the tile lets go of it while the pop-up
 * has it, and takes it back a moment after the pop-up closes.
 */
const ONE_PLACE = Platform.OS === 'android';
const HAND_BACK_MS = ONE_PLACE ? 250 : 0;

/**
 * The two players behind the Following Board's tiles. Each is lent to whichever tile should
 * be playing; opening that post lends the same player to the pop-up, so it carries on from
 * the same second with nothing to load.
 */
export function useBoardPlayers({
  cards,
  wanted,
  playing,
  openId,
  soundId = null,
}: {
  cards: DeckCard[];
  /** Posts that should play, at most two. */
  wanted: string[];
  /** False stops the tiles (another screen, or the pop-up, is in front). */
  playing: boolean;
  /** The post in the pop-up, if any. */
  openId: string | null;
  /** The one tile playing with sound, if any. */
  soundId?: string | null;
}) {
  // Which post each player holds. A post keeps its player while it's still wanted.
  const [slots, setSlots] = useState<(string | null)[]>([null, null]);
  // The pop-up's post keeps its player until the pop-up has gone.
  const [lent, setLent] = useState<string | null>(null);
  useEffect(() => {
    if (openId) {
      setLent(openId);
      return;
    }
    const t = setTimeout(() => setLent(null), HAND_BACK_MS);
    return () => clearTimeout(t);
  }, [openId]);
  const held = openId ?? lent;

  useEffect(() => {
    if (held) return;
    setSlots((prev) => {
      const kept = prev.map((id) => (id && wanted.includes(id) ? id : null));
      const fresh = wanted.filter((id) => !kept.includes(id));
      const next = kept.map((id) => id ?? fresh.shift() ?? null);
      return next.every((id, i) => id === prev[i]) ? prev : next;
    });
  }, [wanted, held]);

  const card = (i: number) => cards.find((c) => c.id === slots[i]) ?? null;
  const a = usePlayer(card(0), playing && !held, held !== null && held === slots[0], !!soundId && soundId === slots[0]);
  const b = usePlayer(card(1), playing && !held, held !== null && held === slots[1], !!soundId && soundId === slots[1]);

  const playerFor = useCallback(
    (id: string): VideoPlayer | null =>
      a.readyId === id ? a.player : b.readyId === id ? b.player : null,
    [a.readyId, a.player, b.readyId, b.player],
  );
  const onTile = useCallback(
    (id: string) => (ONE_PLACE && held === id ? null : playerFor(id)),
    [held, playerFor],
  );
  return { playerFor, onTile };
}

function usePlayer(card: DeckCard | null, playing: boolean, lent: boolean, loud: boolean) {
  // Starts empty, like every other player here: one with a source buffers even when paused.
  const player = useVideoPlayer(null, (p) => {
    p.loop = true;
    p.muted = true;
    p.keepScreenOnWhilePlaying = false;
    // A few seconds, so scrolling past doesn't fetch the whole clip.
    p.bufferOptions = { preferredForwardBufferDuration: 5 };
    p.timeUpdateEventInterval = 1;
  });
  // Only once it holds this post: before that it would show the last one's picture.
  const [readyId, setReadyId] = useState<string | null>(null);
  const id = card?.id ?? null;
  const url = useRef('');
  const want = useRef(false);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (card) url.current = card.media_url;
    want.current = playing;
  });

  useEffect(() => {
    asked.current = id;
    setReadyId(null);
    if (!id) {
      player.pause();
      void player.replaceAsync(null).catch(() => {});
      return;
    }
    player
      .replaceAsync(cachedVideoUri(url.current))
      .then(() => {
        if (asked.current !== id) return;
        setReadyId(id);
        if (want.current) player.play();
      })
      .catch(() => {}); // the still stays
  }, [id, player]);

  // A tile is silent unless its sound was turned on there; the pop-up decides for itself
  // while it has the player.
  useEffect(() => {
    player.keepScreenOnWhilePlaying = lent || loud; // silent tiles don't keep the phone awake
    if (lent) return;
    player.muted = !loud;
    if (readyId && playing) player.play();
    else player.pause();
  }, [lent, loud, playing, readyId, player]);

  // iOS stops players when the app goes to the background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (lent || !readyId) return;
      if (s === 'active' && playing) player.play();
      else player.pause();
    });
    return () => sub.remove();
  }, [lent, playing, readyId, player]);

  const long = !!card?.duration_seconds;
  useEffect(() => {
    if (!long) return;
    const sub = player.addListener('timeUpdate', ({ currentTime }) => {
      if (currentTime >= LONG_VIDEO_SECONDS) player.currentTime = 0;
    });
    return () => sub.remove();
  }, [long, player]);

  return { player, readyId };
}
