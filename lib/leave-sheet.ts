import { createContext, useCallback, useContext } from 'react';
import { useRouter, type Href } from 'expo-router';

/**
 * Links inside a sheet or pop-up (a separate window over the app) must close it first, or
 * the new screen opens underneath where nobody sees it. A sheet provides how to leave it;
 * anything inside navigates with useOpen().
 */
export type LeaveSheet = (go: () => void) => void;
export const LeaveSheetContext = createContext<LeaveSheet | null>(null);

export function useOpen(): (href: Href) => void {
  const router = useRouter();
  const leave = useContext(LeaveSheetContext);
  return useCallback(
    (href: Href) => {
      const go = () => router.push(href);
      if (leave) leave(go);
      else go();
    },
    [router, leave],
  );
}
