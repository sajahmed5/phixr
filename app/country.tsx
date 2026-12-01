import { Ionicons } from '@expo/vector-icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { ReportFab } from '@/components/report-issue';
import { AuthScreen } from '@/components/ui/auth-screen';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { PickField } from '@/components/ui/pick-field';
import { BRAND } from '@/constants/config';
import { COUNTRIES, inSentence, isCountry, US_STATES } from '@/constants/countries';
import { useAuth } from '@/lib/auth-context';
import { countryError, keepMyCountry, phoneCountry, setMyCountry } from '@/lib/country';
import { useAndroidBack } from '@/lib/use-android-back';

/**
 * The country you live in: asked once of people who joined before it was part of signing
 * up (no way past it), when you seem to have moved (`seen`), or changed from Settings.
 */
export default function CountryScreen() {
  const router = useRouter();
  const { profile, reload } = useAuth();
  const { seen: seenParam } = useLocalSearchParams<{ seen?: string }>();
  const seen = isCountry(seenParam) ? seenParam : null;
  const first = !profile?.country;
  const [country, setCountry] = useState<string | null>(profile?.country ?? phoneCountry());
  const [usState, setUsState] = useState<string | null>(profile?.us_state ?? null);
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useAndroidBack(first, () => {});

  const close = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)'));
  const run = async (save: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await save();
      reload();
      close();
    } catch (e) {
      setError(countryError(e));
    } finally {
      setBusy(false);
    }
  };
  const save = (code: string | null, how: 'settings' | 'asked') => {
    if (!code) return setError('Choose the country you live in.');
    if (code === 'US' && !usState) return setError('Choose your state.');
    void run(() => setMyCountry(code, code === 'US' ? usState : null, how));
  };

  const asking = !!seen && !first && !moved;
  return (
    <>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: !first }} />
      {asking ? (
        <AuthScreen
          key="asking"
          title={`Do you still live in ${inSentence(profile.country as string)}?`}
          subtitle={`You’ve been in ${inSentence(seen)} for a while. If you’re only visiting, keep your choice.`}
          footer={
            <>
              {error ? <FormMessage tone="error">{error}</FormMessage> : null}
              <Button
                title={`Yes, I live in ${inSentence(profile.country as string)}`}
                loading={busy}
                onPress={() => void run(() => keepMyCountry(seen))}
              />
              <Button
                title={`No, I live in ${inSentence(seen)}`}
                variant="secondary"
                disabled={busy}
                onPress={() => {
                  setCountry(seen);
                  if (seen === 'US') setMoved(true);
                  else save(seen, 'asked');
                }}
              />
            </>
          }>
          <Ionicons name="location-outline" size={40} color={BRAND.accent} />
        </AuthScreen>
      ) : (
        <AuthScreen
          key="choose"
          title={first ? 'Which country do you live in?' : 'Country you live in'}
          subtitle={
            first
              ? 'We’ve started asking everyone, because some rules depend on it. Nobody else sees this.'
              : 'Nobody else sees this. Some rules depend on it.'
          }
          onBack={first ? undefined : close}
          footer={
            <>
              {error ? <FormMessage tone="error">{error}</FormMessage> : null}
              <Button
                title={first ? 'Continue' : 'Save'}
                loading={busy}
                onPress={() => save(country, moved ? 'asked' : 'settings')}
              />
            </>
          }>
          <PickField
            label="Country"
            placeholder="Choose your country"
            options={COUNTRIES}
            value={country}
            onPick={(c) => {
              setError(null);
              setCountry(c);
            }}
          />
          {country === 'US' ? (
            <PickField
              label="State"
              placeholder="Choose your state"
              options={US_STATES}
              value={usState}
              onPick={(c) => {
                setError(null);
                setUsState(c);
              }}
            />
          ) : null}
        </AuthScreen>
      )}
      <ReportFab />
    </>
  );
}
