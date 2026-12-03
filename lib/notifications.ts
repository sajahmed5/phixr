import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { asError } from '@/lib/as-error';
import { Sentry } from '@/lib/sentry';
import { supabase } from '@/lib/supabase';

/** Re-upsert a push token at most this often when nothing about it changed. */
const REREGISTER_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const registeredKey = (userId: string) => `push_registered:${userId}`;

export type NotificationType =
  | 'new_follower'
  | 'follow_request'
  | 'follow_accepted'
  | 'comment'
  | 'reply'
  | 'comment_reaction'
  | 'reach_milestone'
  | 'moderation'
  | 'message'
  | 'mention'
  | 'like'
  | 'report_update'
  | 'partnership_request'
  | 'partnership_update'
  | 'schedule_update'
  | 'collab_invite'
  | 'collab_update'
  | 'team_invite'
  | 'new_login'
  | 'backup_code_attempts'
  | 'creator_digest'
  | 'video_update'
  | 'follow_invite'
  | 'parent_request'
  | 'parent_update';

export type InboxNotification = {
  id: string;
  type: NotificationType;
  count: number;
  payload: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
  actor_handle: string | null;
  actor_display_name: string | null;
  actor_avatar_url: string | null;
  post_id: string | null;
  post_thumbnail: string | null;
  comment_id: string | null;
};

export type RegisterResult = 'registered' | 'denied' | 'unsupported' | 'unavailable';

/**
 * Register this device for push. Call AFTER onboarding (not signup) — asking before
 * the user has seen value gets it denied. Fails soft: a denied permission or a missing
 * EAS project never throws or breaks the app; we just don't register a token.
 */
export async function registerPushToken(): Promise<RegisterResult> {
  if (Platform.OS === 'web') return 'unsupported'; // expo push is native-only
  if (!Device.isDevice) return 'unsupported'; // push doesn't work on simulators
  const projectId =
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
    Constants.easConfig?.projectId;
  try {
    // Inside the try: on Android the channel and permission calls can fail too, and
    // nothing above this function waits for it, so a failure here was an unhandled error.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    let granted = existing.granted;
    if (!granted && existing.canAskAgain) {
      granted = (await Notifications.requestPermissionsAsync()).granted;
    }
    if (!granted) return 'denied';

    const { data: token } = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    const { data: s } = await supabase.auth.getSession();
    const userId = s.session?.user.id;
    if (!userId) return 'unavailable';
    // Same token already registered recently for this account → skip the upsert.
    // (Cold starts otherwise re-upsert an unchanged row on every launch.)
    try {
      const prev = await AsyncStorage.getItem(registeredKey(userId));
      if (prev) {
        const { token: t, at } = JSON.parse(prev) as { token: string; at: number };
        if (t === token && Date.now() - at < REREGISTER_AFTER_MS) return 'registered';
      }
    } catch {
      // Unreadable marker — fall through and register normally.
    }
    await supabase.from('push_tokens').upsert({
      token,
      user_id: userId,
      platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web',
      updated_at: new Date().toISOString(),
    });
    void AsyncStorage.setItem(registeredKey(userId), JSON.stringify({ token, at: Date.now() })).catch(() => {});
    return 'registered';
  } catch (e) {
    // No EAS project configured, or Expo push service unreachable — non-fatal. Reported
    // with a label, so a failure here shows up in Sentry as push setup, not a mystery.
    Sentry.captureException(asError(e, 'Push setup failed'), {
      level: 'warning',
      tags: { area: 'push-register' },
    });
    return 'unavailable';
  }
}

/** Remove this device's token (on sign-out) so a signed-out device stops receiving pushes. */
export async function unregisterPushToken(): Promise<void> {
  try {
    if (!Device.isDevice) return;
    const projectId =
      (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
      Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined,
    );
    // Forget "registered recently" first, or signing back in would skip registering.
    const { data: s } = await supabase.auth.getSession();
    if (s.session) await AsyncStorage.removeItem(registeredKey(s.session.user.id)).catch(() => {});
    await supabase.from('push_tokens').delete().eq('token', token);
  } catch {
    // best effort
  }
}

/** After signing out other devices: stop their notifications too. This one is registered again. */
export async function dropOtherDevices(): Promise<void> {
  const { data: s } = await supabase.auth.getSession();
  const userId = s.session?.user.id;
  if (!userId) return;
  const { error } = await supabase.from('push_tokens').delete().eq('user_id', userId);
  if (error) throw error;
  await AsyncStorage.removeItem(registeredKey(userId)).catch(() => {});
  await registerPushToken();
}

export async function getNotifications(before?: string): Promise<InboxNotification[]> {
  const { data, error } = await supabase.rpc('get_notifications', {
    _limit: 40,
    _before: before ?? null,
  });
  if (error) throw error;
  return (data ?? []) as InboxNotification[];
}

export async function getUnreadCount(): Promise<number> {
  const { data, error } = await supabase.rpc('unread_notification_count');
  if (error) return 0;
  return Number(data ?? 0);
}

export async function markRead(ids?: string[]): Promise<void> {
  await supabase.rpc('mark_notifications_read', { _ids: ids ?? null });
}
