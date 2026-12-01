import { Ionicons } from '@expo/vector-icons';
import { usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { BRAND } from '@/constants/config';
import { useAuth } from '@/lib/auth-context';
import { dismissCameraCoach, isCameraCoachArmed, onCameraCoachChange } from '@/lib/coach-marks';
import { supabase } from '@/lib/supabase';

/**
 * A one-shot callout that points at the centre camera tab, nudging the user to make
 * their first post. Armed when the first-run tutorial finishes; dismissed on tap or once
 * a post is created. Rendered app-wide (next to the tab bar) but only visible while armed.
 */
// Tabs that show the camera button this points at — but not the swipe deck (Home),
// where the bubble would sit on top of the card's name, caption and tags, nor Messages,
// where it would collide with the New message button.
const TAB_PATHS = new Set(['/following', '/profile']);

// A nudge, not a permanent overlay: shown for a few seconds once per app launch (until
// the user posts or taps it, which retires it for good).
const SHOW_FOR_MS = 6000;
let shownThisLaunch = false;

export function CameraCoachMark() {
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [expired, setExpired] = useState(shownThisLaunch);
  // The hint is kept per phone, but it's only for an account with nothing posted.
  const { user } = useAuth();
  const [noPosts, setNoPosts] = useState<string | null>(null); // the account known to have none

  // Opening the camera is exactly what the hint asks for — job done.
  useEffect(() => {
    if (visible && pathname === '/camera') void dismissCameraCoach();
  }, [pathname, visible]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      void isCameraCoachArmed().then((armed) => {
        if (active) setVisible(armed);
      });
    };
    refresh();
    const unsub = onCameraCoachChange(refresh);
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const onTab = TAB_PATHS.has(pathname);
  const uid = user?.id;
  useEffect(() => {
    if (!uid || !visible || !onTab || expired) return;
    let active = true;
    void supabase
      .from('posts')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', uid)
      .then(({ count, error }) => {
        if (active) setNoPosts(!error && count === 0 ? uid : null);
      });
    return () => {
      active = false;
    };
  }, [uid, visible, onTab, expired]);

  const show = visible && onTab && !expired && !!uid && noPosts === uid;
  useEffect(() => {
    if (!show) return;
    shownThisLaunch = true;
    const t = setTimeout(() => setExpired(true), SHOW_FOR_MS);
    return () => clearTimeout(t);
  }, [show]);

  if (!show) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.wrap, { bottom: insets.bottom + 64 }]}
      accessibilityRole="alert">
      <Pressable
        onPress={() => void dismissCameraCoach()}
        style={[styles.bubble, { backgroundColor: BRAND.accent }]}
        accessibilityLabel="Got it">
        <Ionicons name="camera" size={16} color={BRAND.onAccent} />
        <ThemedText type="smallBold" style={{ color: BRAND.onAccent }}>
          Tap here to make your first post
        </ThemedText>
      </Pressable>
      <View style={[styles.pointer, { borderTopColor: BRAND.accent }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  bubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 20,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  pointer: {
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
});
