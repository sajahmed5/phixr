import AsyncStorage from '@react-native-async-storage/async-storage';
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Storage for private things kept on this phone (messages). Encrypted with a key that only
 * exists in the Keychain / Keystore, so a copied or backed-up app folder can't be read.
 * In a browser there is nowhere safe for a key, so nothing is kept there at all.
 */
const KEY = 'phixr.private-key.v1';
const MARK = 'e1:';

let key: Promise<AESEncryptionKey> | null = null;

// One write at a time per name, so an older one can't land after a newer one.
const queues = new Map<string, Promise<unknown>>();
function inTurn<T>(name: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(name) ?? Promise.resolve()).catch(() => {}).then(run);
  queues.set(name, next);
  return next;
}

async function loadKey(): Promise<AESEncryptionKey> {
  const saved = await SecureStore.getItemAsync(KEY);
  if (saved) return AESEncryptionKey.import(saved, 'hex');
  const made = await AESEncryptionKey.generate();
  // Stays on this phone: never in a backup or on another device.
  await SecureStore.setItemAsync(KEY, await made.encoded('hex'), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
  return made;
}

function getKey(): Promise<AESEncryptionKey> {
  key ??= loadKey().catch((e) => {
    key = null; // a locked Keychain is temporary
    throw e;
  });
  return key;
}

export async function setPrivate(name: string, value: unknown): Promise<void> {
  if (Platform.OS === 'web') return;
  const text = JSON.stringify(value); // as it is now, not when its turn comes
  await inTurn(name, () => write(name, text));
}

async function write(name: string, text: string): Promise<void> {
  const sealed = await aesEncryptAsync(new TextEncoder().encode(text), await getKey());
  await AsyncStorage.setItem(name, MARK + (await sealed.combined('base64')));
}

/** Null when there's nothing, or it can't be read (another phone's key, for example). */
export async function getPrivate<T>(name: string): Promise<T | null> {
  if (Platform.OS === 'web') return null;
  const raw = await AsyncStorage.getItem(name);
  if (!raw) return null;
  // Saved by an older version, before encryption: read once, then saved encrypted.
  if (!raw.startsWith(MARK)) return JSON.parse(raw) as T;
  const bytes = await aesDecryptAsync(AESSealedData.fromCombined(raw.slice(MARK.length)), await getKey());
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

/** Forget something kept here. */
export async function removePrivate(name: string): Promise<void> {
  await inTurn(name, () => AsyncStorage.removeItem(name));
}

/** Once per launch: anything an older version left readable is encrypted, or removed. */
export async function sealOldPrivate(prefixes: string[]): Promise<void> {
  try {
    const names = (await AsyncStorage.getAllKeys()).filter((k) => prefixes.some((p) => k.startsWith(p)));
    for (const name of names) {
      await inTurn(name, async () => {
        const raw = await AsyncStorage.getItem(name);
        if (!raw || raw.startsWith(MARK)) return;
        if (Platform.OS === 'web') await AsyncStorage.removeItem(name);
        else await write(name, raw);
      }).catch(() => {}); // the Keychain is locked: tried again next launch
    }
  } catch {
    // best effort
  }
}
