import * as Notifications from 'expo-notifications';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';

/**
 * Runs `reload` when there may be word from the Phixr team while this screen is open: one of
 * their notifications lands, you come back to the screen, or come back to the app.
 */
export function useTeamNews(reload: () => void): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  }, [reload]);
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      // The screen's own first load covers the first time.
      if (opened.current) latest.current();
      opened.current = true;
      const app = AppState.addEventListener('change', (s) => {
        if (s === 'active') latest.current();
      });
      const note =
        Platform.OS === 'web'
          ? null
          : Notifications.addNotificationReceivedListener((n) => {
              if (n.request.content.data?.type === 'moderation') latest.current();
            });
      return () => {
        app.remove();
        note?.remove();
      };
    }, []),
  );
}
