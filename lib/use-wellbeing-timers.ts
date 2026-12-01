import AsyncStorage from '@react-native-async-storage/async-storage';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';

import { useAuth } from '@/lib/auth-context';
import { getClientSettings } from '@/lib/settings';
import { getMyWellbeing } from '@/lib/wellbeing';

/** Still using the deck if it was touched this recently (long enough for a video or two). */
const IN_USE_MS = 2 * 60 * 1000;
const BREAK_MS = 5 * 60 * 1000;

/**
 * Part 14D: daily time reminder + take-a-break.
 *
 * The daily reminder counts the minutes the app is open. Optional for adults (their own
 * minutes), ON BY DEFAULT for teens (admin setting teen_time_reminder_minutes; 0 turns it
 * off platform-wide).
 *
 * Take-a-break counts minutes of actually using the deck, and starts again after five
 * minutes away from it. Adults are offered it once and never again (Saj, 2026-12-01);
 * under-18s at most once a day.
 *
 * Call the returned function whenever the deck is touched.
 */
export function useWellbeingTimers(): () => void {
  const { user, profile } = useAuth();
  const uid = user?.id;
  const isMinor = (profile as { age_band?: string } | null)?.age_band === 'minor';

  const continuous = useRef(0);
  const focused = useIsFocused();
  const focusedRef = useRef(focused);
  useEffect(() => {
    focusedRef.current = focused;
  }, [focused]);
  const touchedAt = useRef(0);
  const onUse = useCallback(() => {
    // A real break: start counting again.
    if (Date.now() - touchedAt.current > BREAK_MS) continuous.current = 0;
    touchedAt.current = Date.now();
  }, []);

  useEffect(() => {
    if (!uid) return;
    let reminderMin: number | null = null;
    let breakMin = 30;
    let alive = true;

    void (async () => {
      try {
        const cs = (await getClientSettings()) as Record<string, unknown>;
        breakMin = Number(cs.take_break_minutes) || 30;
        const teenDefault = Number(cs.teen_time_reminder_minutes) || 0;
        const mine = await getMyWellbeing().catch(() => null);
        reminderMin = mine?.time_reminder_minutes ?? (isMinor && teenDefault > 0 ? teenDefault : null);
      } catch {
        // timers are a kindness, never a blocker
      }
    })();

    const dayKey = () => `wellbeing:minutes:${uid}:${new Date().toISOString().slice(0, 10)}`;
    const tick = setInterval(() => {
      if (!alive || AppState.currentState !== 'active') return;
      const inUse = focusedRef.current && Date.now() - touchedAt.current < IN_USE_MS;
      if (inUse) continuous.current += 1;
      void (async () => {
        try {
          const key = dayKey();
          const total = (parseInt((await AsyncStorage.getItem(key)) ?? '0', 10) || 0) + 1;
          await AsyncStorage.setItem(key, String(total));

          if (reminderMin && total >= reminderMin) {
            const flag = `${key}:reminded`;
            if (!(await AsyncStorage.getItem(flag))) {
              await AsyncStorage.setItem(flag, '1');
              Alert.alert(
                'Time check',
                `You've been swiping for ${total} minutes today. Just so you know 💛`,
                [{ text: 'Thanks' }],
              );
              return; // one prompt per tick at most
            }
          }
          if (inUse && continuous.current >= breakMin) {
            const offeredKey = `wellbeing:stretch:${uid}`;
            const offered = await AsyncStorage.getItem(offeredKey);
            const today = key.slice(-10);
            if (isMinor ? offered === today : offered) return;
            await AsyncStorage.setItem(offeredKey, today);
            Alert.alert(
              'Fancy a stretch?',
              `You've been going ${continuous.current} minutes straight. The deck will still be here.`,
              [{ text: 'Keep going' }, { text: 'Take a break', style: 'cancel' }],
            );
          }
        } catch {
          // storage hiccups never interrupt the deck
        }
      })();
    }, 60 * 1000);

    return () => {
      alive = false;
      clearInterval(tick);
    };
  }, [uid, isMinor]);

  return onUse;
}
