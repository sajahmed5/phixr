import * as Localization from 'expo-localization';
import * as Location from 'expo-location';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { isCountry } from '@/constants/countries';
import { hasLocationPermission } from '@/lib/location';
import { supabase } from '@/lib/supabase';

/**
 * The country someone lives in. Private, and some rules depend on it (the lowest age).
 * The phone's region fills the box in; the server compares the choice with the internet
 * connection's country. Location is never asked for here, and only a country is ever sent.
 */

/** The phone's region setting. */
export function phoneCountry(): string | null {
  try {
    const code = Localization.getLocales()[0]?.regionCode?.toUpperCase() ?? null;
    return isCountry(code) ? code : null;
  } catch {
    return null;
  }
}

export type CountryCheck = {
  /** Where the internet connection seems to be, if we know. */
  seen: string | null;
  seen_min_age: number;
  /** The lowest age: the stricter of the two countries. */
  min_age: number;
};

export async function checkCountry(country: string, usState: string | null): Promise<CountryCheck> {
  const { data, error } = await supabase.rpc('country_check', { _country: country, _us_state: usState });
  if (error) throw error;
  return data as CountryCheck;
}

export async function setMyCountry(country: string, usState: string | null, how: 'settings' | 'asked'): Promise<void> {
  const { error } = await supabase.rpc('set_my_country', { _country: country, _us_state: usState, _how: how });
  if (error) throw error;
}

/** "Yes, I still live there." */
export async function keepMyCountry(seen: string): Promise<void> {
  const { error } = await supabase.rpc('keep_my_country', { _seen: seen });
  if (error) throw error;
}

export function countryError(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String(e.message) : '';
  if (raw.includes('changed too often')) return 'You’ve changed this a few times lately. Try again next month.';
  if (raw.includes('choose a state')) return 'Choose your state.';
  if (raw.includes('under-18s can')) return 'Under-18s can’t change their country. If you’ve moved, contact support.';
  return 'Couldn’t save that. Check your connection and try again.';
}

/** The country from location, for adults who already allow it. Never shows the prompt. */
async function locationCountry(): Promise<string | null> {
  if (Platform.OS === 'web' || !(await hasLocationPermission())) return null;
  try {
    const at = await Location.getLastKnownPositionAsync({ maxAge: 24 * 60 * 60 * 1000 });
    if (!at) return null;
    const [place] = await Location.reverseGeocodeAsync(at.coords);
    const code = place?.isoCountryCode?.toUpperCase() ?? null;
    return isCountry(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * Once a day: what the signs say, for the team. Answers with a country to ask about when
 * someone seems to have moved (the server decides; a holiday isn't a move).
 */
export async function noteMyCountry(userId: string, adult: boolean): Promise<string | null> {
  const key = `country-noted:${userId}`;
  const today = new Date().toISOString().slice(0, 10);
  if ((await AsyncStorage.getItem(key).catch(() => null)) === today) return null;
  const { data, error } = await supabase.rpc('note_my_country', {
    _phone: phoneCountry(),
    _gps: adult ? await locationCountry() : null,
  });
  if (error) return null;
  await AsyncStorage.setItem(key, today).catch(() => {});
  const ask = (data as { ask: string | null } | null)?.ask ?? null;
  return isCountry(ask) ? ask : null;
}

/**
 * The phone's time zone, so night-time rules use the person's own clock (under-18s'
 * notifications wait 10pm-7am; everyone's quiet hours). Sent when it changes.
 */
export async function syncMyTimezone(userId: string): Promise<void> {
  const tz = Localization.getCalendars()[0]?.timeZone ?? null;
  if (!tz) return;
  const key = `tz-sent:${userId}`;
  if ((await AsyncStorage.getItem(key).catch(() => null)) === tz) return;
  const { error } = await supabase.rpc('set_my_timezone', { _tz: tz });
  if (!error) await AsyncStorage.setItem(key, tz).catch(() => {});
}
