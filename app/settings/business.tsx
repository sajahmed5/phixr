import { Ionicons } from '@expo/vector-icons';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ApplicationCard } from '@/components/business/application-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { asError } from '@/lib/as-error';
import { useAuth } from '@/lib/auth-context';
import { myActingBusinesses, setAccountType, type ActingBusiness } from '@/lib/business';
import { confirm } from '@/lib/confirm';

/**
 * Business account (Part 7C): switch account type (18+, server-enforced), the company's
 * application, places, hours, team and inbox. Places have their own screen.
 */
export default function BusinessSettingsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { profile, reload } = useAuth();
  const isBusiness = (profile as { account_type?: string } | null)?.account_type === 'business';
  // Under-18s can't have a business account (the server refuses it too), so no switch is offered.
  const isMinor = profile?.age_band === 'minor';

  const [acting, setActing] = useState<ActingBusiness[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void myActingBusinesses().then(setActing).catch(() => {});
  }, []);

  // A new business goes straight on to its application (it can be left for later), once
  // the account has reloaded as a business.
  const openApplication = useRef(false);
  useEffect(() => {
    if (!isBusiness || !openApplication.current) return;
    openApplication.current = false;
    router.push('/business/apply');
  }, [isBusiness, router]);

  const toggleType = async () => {
    if (busy) return;
    if (isBusiness) {
      if (
        !(await confirm(
          'Switch back to personal?',
          'Business tools (analytics, scheduling, boosts, earnings, bio links) will be hidden, your places removed and your company’s approval ended. Boosts and scheduled posts already set up will still finish. You can switch back any time.',
          'Switch',
        ))
      )
        return;
    }
    setBusy(true);
    try {
      await setAccountType(isBusiness ? 'personal' : 'business');
      openApplication.current = !isBusiness;
      reload();
    } catch (e) {
      // Supabase errors aren't Error objects, so read the message whatever the shape.
      Alert.alert(
        "Couldn't switch",
        asError(e, '').message.includes('18+') ? 'Business accounts are for over-18s.' : 'Please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Business account' }} />
      <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.header}>
            <View style={[styles.typeCard, { borderColor: theme.border }]}>
              <ThemedText type="smallBold">
                {isBusiness ? 'You have a business account' : 'You have a personal account'}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {isBusiness
                  ? 'You get every creator and business tool. Find them all under Business tools on your profile.'
                  : 'Personal accounts are for friends and scrolling: post, swipe, follow and message.'}
              </ThemedText>
            </View>
            {!isBusiness ? (
              <View style={styles.perks}>
                <ThemedText type="smallBold">A business account adds</ThemedText>
                {(
                  [
                    ['bar-chart-outline', 'Analytics for your posts and audience'],
                    ['calendar-outline', 'Drafts and scheduled posts'],
                    ['rocket-outline', 'Boosts to promote your posts'],
                    ['cash-outline', 'Earnings, payouts and paid partnerships'],
                    ['link-outline', 'Bio links and a profile category'],
                    ['storefront-outline', 'Your venue, hours, offers and a team'],
                  ] as const
                ).map(([icon, text]) => (
                  <View key={text} style={styles.perk}>
                    <Ionicons name={icon} size={18} color={BRAND.accent} />
                    <ThemedText type="small" style={styles.perkText}>
                      {text}
                    </ThemedText>
                  </View>
                ))}
                {isMinor ? null : (
                  <ThemedText type="small" themeColor="textSecondary">
                    For over-18s. You can switch back to personal at any time.
                  </ThemedText>
                )}
              </View>
            ) : null}
            {isMinor && !isBusiness ? (
              <ThemedText type="smallBold" themeColor="textSecondary">
                Business accounts are for over-18s.
              </ThemedText>
            ) : (
              <Button
                title={
                  busy ? 'Switching…' : isBusiness ? 'Switch back to personal' : 'Switch to business account'
                }
                variant={isBusiness ? 'secondary' : undefined}
                onPress={toggleType}
                disabled={busy}
              />
            )}
            {isBusiness ? (
              <>
                <ApplicationCard />
                <ThemedText type="smallBold" style={styles.subhead}>
                  Manage
                </ThemedText>
                {(
                  [
                    ['Your places', '/business/places', 'location-outline'],
                    ['Hours, links & offers', '/business/details', 'time-outline'],
                    ['Team', '/business/team', 'people-outline'],
                    ['Business inbox', '/business/inbox', 'chatbubbles-outline'],
                  ] as const
                ).map(([label, path, icon]) => (
                  <Pressable
                    key={path}
                    accessibilityRole="button"
                    onPress={() => router.push(path)}
                    style={[styles.navRow, { borderColor: theme.border }]}>
                    <Ionicons name={icon} size={20} color={theme.textSecondary} />
                    <ThemedText type="smallBold" style={styles.navLabel}>
                      {label}
                    </ThemedText>
                    <Ionicons name="chevron-forward" size={18} color={theme.textSecondary} />
                  </Pressable>
                ))}
              </>
            ) : null}
          </View>
            {acting.length > 0 ? (
              <View style={styles.footer}>
                <ThemedText type="smallBold" style={styles.subhead}>
                  Businesses you help run
                </ThemedText>
                {acting.map((b) => (
                  <View key={b.business_id} style={[styles.claimRow, { borderColor: theme.border }]}>
                    <View style={styles.claimInfo}>
                      <ThemedText type="smallBold" numberOfLines={1}>
                        {b.profiles?.handle ? `@${b.profiles.handle}` : 'Business'}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        You&apos;re {b.role === 'admin' || b.role === 'editor' || b.role === 'analyst' ? 'an' : 'a'} {b.role}
                      </ThemedText>
                    </View>
                    {b.role === 'admin' || b.role === 'editor' ? (
                      <Button
                        title="Details"
                        variant="secondary"
                        onPress={() =>
                          router.push({ pathname: '/business/details', params: { business: b.business_id } })
                        }
                      />
                    ) : null}
                    {b.role !== 'analyst' ? (
                      <Button
                        title="Inbox"
                        variant="secondary"
                        onPress={() =>
                          router.push({ pathname: '/business/inbox', params: { business: b.business_id } })
                        }
                      />
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  typeCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 14, gap: 4 },
  perks: { gap: 10 },
  perk: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  perkText: { flex: 1 },
  fill: { flex: 1 },
  content: { padding: 20, gap: 10 },
  header: { gap: 12, marginBottom: 6 },
  subhead: { marginTop: 10 },
  claimRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
  },
  claimInfo: { flex: 1, gap: 2 },
  footer: { gap: 10, marginTop: 10 },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
  },
  navLabel: { flex: 1 },
});
