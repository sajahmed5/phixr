import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useState } from 'react';
import { CameraTabButton } from '@/components/camera-tab-button';
import { MessagesButton } from '@/components/messages-button';
import { BRAND, TAB_BAR } from '@/constants/config';
import { TAB_BAR_FILL } from '@/constants/theme';
import { floatingTabBarStyle, HOME_TAB_BAR_FILL } from '@/lib/tab-bar-style';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import { AccountSwitcher } from '@/components/account-switcher';
import { useAuth } from '@/lib/auth-context';
import { useInboxBadgeUpdater } from '@/lib/inbox-badge';
import { useNotifications } from '@/lib/notifications-provider';
import { useTabPressGuard } from '@/lib/tab-press-guard';

export default function TabsLayout() {
  const theme = useTheme();
  const scheme = useColorScheme();
  const { user } = useAuth();
  // Keeps the unread count behind the Messages icon (top right) up to date.
  useInboxBadgeUpdater(user?.id);
  // #28: notifications live under Profile (the bell is in its header), so the tab
  // mirrors the bell's actionable-only count.
  const { unread } = useNotifications();
  // Part 11: long-press the profile tab for the account switcher.
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // A tab tapped while a page is still sliding away waits for the slide to finish
  // (iPhone: switching mid-slide left every screen ignoring taps until a restart).
  const holdTabPress = useTabPressGuard();

  return (
    <>
    <Tabs
      screenListeners={({ navigation, route }) => ({
        tabPress: (e) => {
          if (holdTabPress(() => navigation.navigate(route.name))) e.preventDefault();
        },
      })}
      screenOptions={{
        tabBarActiveTintColor: BRAND.accent,
        tabBarInactiveTintColor: theme.textSecondary,
        // Icons-only, like Instagram's nav — the pill stays compact and labels never clip.
        tabBarShowLabel: false,
        headerStyle: { backgroundColor: theme.background },
        headerTitleStyle: { color: theme.text },
        headerShadowVisible: false,
        // Instagram-style: a rounded pill floating above the bottom edge, so the feed
        // flows under it. Screens that scroll pad their content by TAB_BAR_CLEARANCE.
        tabBarStyle: floatingTabBarStyle(TAB_BAR_FILL[scheme === 'dark' ? 'dark' : 'light']),
        tabBarItemStyle: { height: TAB_BAR.height, paddingVertical: 8 },
      }}>
      {/* 1. Home — worldwide feed. Full-screen (#78): no header; the phixr lockup and
          search sit on the photo (drawn by the screen itself), and the pill turns dark
          glass so it reads as part of the photo rather than a slab on top (#77). */}
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          headerShown: false,
          tabBarStyle: floatingTabBarStyle(HOME_TAB_BAR_FILL),
          tabBarInactiveTintColor: '#FFFFFF',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'home' : 'home-outline'} size={size} color={color} />
          ),
        }}
      />

      {/* 2. Following — following feed */}
      <Tabs.Screen
        name="following"
        options={{
          title: 'Following',
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'people' : 'people-outline'} size={size} color={color} />
          ),
          headerRight: () => <MessagesButton style={{ marginRight: 12 }} />,
        }}
      />

      {/* 3. Camera — centre position, visually emphasised */}
      <Tabs.Screen
        name="camera"
        options={{
          title: 'Camera',
          tabBarLabel: () => null,
          tabBarButton: (props) => <CameraTabButton {...props} />,
          // Immersive capture: no header, no tab bar — the camera UI has its own controls
          // (close, flash, flip) and fills the screen. Exit via the in-screen X button.
          headerShown: false,
          tabBarStyle: { display: 'none' },
        }}
      />

      {/* 4. Discover — Search and the map, Phixr's main draw (Saj, 3 December). It took
          Messages' place; Messages is the icon top right on the main screens. */}
      <Tabs.Screen
        name="discover"
        options={{
          title: 'Discover',
          headerShown: false,
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'compass' : 'compass-outline'} size={size} color={color} />
          ),
        }}
      />

      {/* 5. Profile — own profile */}
      <Tabs.Screen
        name="profile"
        listeners={{ tabLongPress: () => setSwitcherOpen(true) }}
        options={{
          title: 'Profile',
          tabBarBadge: unread > 0 ? (unread > 9 ? '9+' : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: BRAND.accent, color: BRAND.onAccent, fontSize: 11 },
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons name={focused ? 'person' : 'person-outline'} size={size} color={color} />
          ),
          // #106: the profile draws its own top on the cover (bell + gear sit on it).
          headerShown: false,
        }}
      />
    </Tabs>
      <AccountSwitcher visible={switcherOpen} onClose={() => setSwitcherOpen(false)} />
    </>
  );
}
