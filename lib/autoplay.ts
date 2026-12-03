/**
 * Whether videos may play by themselves on the Following Board (muted tiles).
 * The choice is in Settings → Display. It starts as Always (report 134, Saj 3 December:
 * "videos should auto play"); Wi-Fi only and Never are there for anyone saving data.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

import {
  isOnline,
  isUnmeteredConnection,
  onConnectivityChange,
  onNetworkChange,
} from '@/lib/connectivity';

export type AutoplayPreference = 'wifi' | 'always' | 'never';

const KEY = 'phixr.board.autoplay';

let pref: AutoplayPreference = 'always';
const listeners = new Set<(p: AutoplayPreference) => void>();

/** Load the persisted value once (call at startup). */
export async function loadAutoplayPreference(): Promise<void> {
  const v = await AsyncStorage.getItem(KEY).catch(() => null);
  // Only a choice someone made is stored, so a saved Wi-Fi only is kept.
  if (v === 'wifi' || v === 'never') {
    pref = v;
    listeners.forEach((l) => l(v));
  }
}

export function getAutoplayPreference(): AutoplayPreference {
  return pref;
}

export function setAutoplayPreference(next: AutoplayPreference): void {
  pref = next;
  listeners.forEach((l) => l(next));
  void AsyncStorage.setItem(KEY, next).catch(() => {});
}

function allowedNow(): boolean {
  if (pref === 'never' || !isOnline()) return false;
  return pref === 'always' || isUnmeteredConnection();
}

/** True while tiles may play: the setting, the connection and Reduce Motion all allow it. */
export function useAutoplayAllowed(): boolean {
  const [allowed, setAllowed] = useState(allowedNow);
  // Assume Reduce Motion until the phone says otherwise, so nothing moves by mistake.
  const [still, setStill] = useState(true);
  useEffect(() => {
    const check = () => setAllowed(allowedNow());
    check();
    listeners.add(check);
    const offs = [onConnectivityChange(check), onNetworkChange(check)];
    return () => {
      listeners.delete(check);
      offs.forEach((off) => off());
    };
  }, []);
  useEffect(() => {
    let alive = true;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => alive && setStill(on))
      .catch(() => alive && setStill(false));
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return allowed && !still;
}

/** A tile that could play, where it sits in the scrolled content. */
export type TileBox = { id: string; y: number; h: number };

/** How many tiles play at once: phones have few video decoders, and Home holds some too. */
export const MAX_PLAYING = 2;
/** This much of a tile must be on screen. */
const SEEN = 0.6;

/** The tiles that should play for the part of the content on screen: nearest the middle. */
export function pickPlaying(tiles: TileBox[], top: number, bottom: number): string[] {
  const middle = (top + bottom) / 2;
  return tiles
    .filter((t) => t.h > 0 && (Math.min(t.y + t.h, bottom) - Math.max(t.y, top)) / t.h >= SEEN)
    .map((t) => ({ id: t.id, off: Math.abs(t.y + t.h / 2 - middle) }))
    .sort((a, b) => a.off - b.off)
    .slice(0, MAX_PLAYING)
    .map((t) => t.id);
}
