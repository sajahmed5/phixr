import type { VideoPlayer } from 'expo-video';
import { useEffect } from 'react';

import type { Trim } from '@/lib/video-trim';

/** Plays only the chosen part, round and round. */
export function useTrimmedLoop(player: VideoPlayer, trim: Trim | undefined): void {
  const start = trim ? trim.startMs / 1000 : null;
  const end = trim ? trim.endMs / 1000 : null;
  useEffect(() => {
    if (start === null || end === null) return;
    // eslint-disable-next-line react-hooks/immutability -- expo-video's player is a mutable controller by design
    player.timeUpdateEventInterval = 0.1;
    const back = () => {
      player.currentTime = start;
    };
    if (player.status === 'readyToPlay') back();
    const ready = player.addListener('statusChange', ({ status }) => {
      if (status === 'readyToPlay' && player.currentTime < start - 0.2) back();
    });
    const tick = player.addListener('timeUpdate', ({ currentTime }) => {
      if (currentTime >= end || currentTime < start - 0.5) back();
    });
    return () => {
      ready.remove();
      tick.remove();
    };
  }, [player, start, end]);
}
