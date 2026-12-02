import { router } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { setAccountUnread } from '@/lib/accounts';
import { useAuth } from '@/lib/auth-context';
import { notify } from '@/lib/confirm';
import {
  getUnreadCount,
  markRead,
  registerPushToken,
  type NotificationType,
} from '@/lib/notifications';

// expo-notifications is native-only. On web these APIs are absent (and throw), so the
// whole provider degrades to a no-op there — web has no push and no OS badge.
const NATIVE = Platform.OS !== 'web';

// Foreground display behaviour (must be set once, before any notification arrives).
if (NATIVE) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: true,
    }),
  });
}

type Ctx = { unread: number; refreshUnread: () => Promise<void>; clearAll: () => Promise<void> };
const NotificationsContext = createContext<Ctx>({
  unread: 0,
  refreshUnread: async () => {},
  clearAll: async () => {},
});

/** Deep-link a notification to the right screen from its data payload. */
function route(
  data:
    | { type?: NotificationType; post_id?: string | null; actor?: string | null; conversation_id?: string | null }
    | undefined,
) {
  const type = data?.type;
  if (!type) return router.push('/notifications');
  if (type === 'message' && data?.conversation_id)
    return router.push({ pathname: '/conversation/[id]', params: { id: data.conversation_id } });
  if (type === 'follow_request') return router.push('/profile/requests');
  if ((type === 'new_follower' || type === 'follow_accepted') && data?.actor)
    return router.push(`/u/${data.actor}`);
  if (type === 'reach_milestone') return router.push('/analytics');
  if (type === 'moderation' && data?.post_id) return router.push(`/post/${data.post_id}/edit`);
  if (
    (type === 'comment' || type === 'reply' || type === 'comment_reaction' || type === 'mention' || type === 'video_update') &&
    data?.post_id
  )
    return router.push(`/post/${data.post_id}`);
  return router.push('/notifications');
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { status, user, switchAccount } = useAuth();
  // Push taps outlive any one render, so they read the latest account from here.
  const account = useRef({ status, id: user?.id, switchAccount });
  useEffect(() => {
    account.current = { status, id: user?.id, switchAccount };
  }, [status, user?.id, switchAccount]);
  const [unread, setUnread] = useState(0);
  const registered = useRef<string | null>(null);

  const refreshUnread = useCallback(async () => {
    const n = await getUnreadCount();
    setUnread(n);
    if (NATIVE) await Notifications.setBadgeCountAsync(n).catch(() => {});
    // Part 11: mirror into the account vault for the switcher badge.
    if (user?.id) void setAccountUnread(user.id, n).catch(() => {});
  }, [user?.id]);

  const unreadRef = useRef(0);
  useEffect(() => {
    unreadRef.current = unread;
  }, [unread]);
  const clearAll = useCallback(async () => {
    // Always: the number counts only what needs you, and the rest would stay marked as new.
    await markRead();
    if (unreadRef.current > 0) await refreshUnread();
  }, [refreshUnread]);

  // Register the push token AFTER onboarding — status 'ready' means verified +
  // profile + onboarding complete. Runs once per session.
  useEffect(() => {
    // Part 11: `registered` is per-ACCOUNT — a switch re-registers so the
    // device token row exists for every signed-in account.
    if (status === 'ready' && registered.current !== user?.id) {
      registered.current = user?.id ?? null;
      void registerPushToken().catch(() => {});
      void refreshUnread();
    }
    if (status === 'signedOut') {
      registered.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset badge on sign-out
      setUnread(0);
    }
  }, [status, refreshUnread]);

  // Foreground pushes → keep the badge fresh.
  useEffect(() => {
    if (!NATIVE) return;
    const sub = Notifications.addNotificationReceivedListener(() => void refreshUnread());
    return () => sub.remove();
  }, [refreshUnread]);

  // Taps on a notification → deep link. Also handle a cold start from a tap.
  useEffect(() => {
    if (!NATIVE) return;
    let alive = true;
    const open = async (data: Record<string, unknown>) => {
      const forAccount = data?.account_user_id as string | undefined;
      if (forAccount) {
        // A cold start from a tap gets here before anyone is signed in: wait for that.
        for (let i = 0; i < 60 && alive && account.current.status === 'loading'; i += 1) {
          await new Promise((r) => setTimeout(r, 500));
        }
        if (!alive || account.current.status !== 'ready') return;
        // Part 11: a push for another signed-in account switches to it first. If that
        // fails, nothing opens: it would be the wrong account's screen.
        if (account.current.id !== forAccount) {
          try {
            await account.current.switchAccount(forAccount);
          } catch (e) {
            notify('Couldn’t switch account', e instanceof Error ? e.message : 'Switch to that account to see this.');
            return;
          }
          const there = () => account.current.status === 'ready' && account.current.id === forAccount;
          for (let i = 0; i < 40 && alive && !there(); i += 1) {
            await new Promise((r) => setTimeout(r, 250));
          }
          if (!there()) return;
        }
      }
      if (alive) route(data as never);
    };
    const sub = Notifications.addNotificationResponseReceivedListener((resp) => {
      void open(resp.notification.request.content.data as Record<string, unknown>);
    });
    Notifications.getLastNotificationResponseAsync().then((resp) => {
      if (resp) void open(resp.notification.request.content.data as Record<string, unknown>);
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);

  const value = useMemo<Ctx>(
    () => ({ unread, refreshUnread, clearAll }),
    [unread, refreshUnread, clearAll],
  );
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export function useNotifications(): Ctx {
  return useContext(NotificationsContext);
}
