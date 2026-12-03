import { useNavigation } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

// Longest a tab tap waits for a page to finish sliding away. iOS's slide is ~350 ms;
// this is only a backstop in case the "finished" signal never comes.
const MAX_WAIT_MS = 800;

type Listenable = { addListener: (event: string, cb: () => void) => () => void };

/**
 * iPhone bug found 3 December: tap Back on a page (Messages, a profile…) and then a
 * tab while the page is still sliding away, and every screen stopped answering taps
 * until Phixr was restarted. Only the tab bar kept working.
 *
 * Used in the tabs layout: while a page above the tabs is still sliding, a tab tap is
 * held and done the moment the slide finishes. Returns `hold(go)`, which says whether
 * the tap was held (true) or should go ahead as normal (false).
 */
export function useTabPressGuard() {
  // The tabs' own place in the app-wide stack: told when a page above starts and stops sliding.
  const navigation = useNavigation() as unknown as Listenable;
  const slidingSince = useRef<number | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finish = useCallback(() => {
    slidingSince.current = null;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const go = pending.current;
    pending.current = null;
    go?.();
  }, []);

  useEffect(() => {
    const offStart = navigation.addListener('transitionStart', () => {
      slidingSince.current = Date.now();
    });
    const offEnd = navigation.addListener('transitionEnd', finish);
    return () => {
      offStart();
      offEnd();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [navigation, finish]);

  return useCallback(
    (go: () => void) => {
      const since = slidingSince.current;
      if (since === null || Date.now() - since > MAX_WAIT_MS) return false;
      pending.current = go; // the latest tap wins
      if (!timer.current) {
        timer.current = setTimeout(finish, Math.max(0, MAX_WAIT_MS - (Date.now() - since)));
      }
      return true;
    },
    [finish],
  );
}
