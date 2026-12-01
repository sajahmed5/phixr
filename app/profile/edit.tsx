import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { useConfirmEmail } from '@/lib/confirm-email';
import { changeHandle, isHandleAvailable, updateOwnProfile } from '@/lib/profile';
import { removeOldPhoto, uploadProfilePhoto } from '@/lib/profile-photo';
import { validateHandleFormat } from '@/lib/validation';

const BIO_MAX = 160;
const NAME_MAX = 40;

export default function EditProfileScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { profile, reload } = useAuth();
  const { ask } = useConfirmEmail();

  const [displayName, setDisplayName] = useState(profile?.display_name ?? '');
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [avatarUri, setAvatarUri] = useState<string | null>(profile?.avatar_url ?? null);
  const [avatarChanged, setAvatarChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentHandle = profile?.handle ?? '';
  const [handle, setHandle] = useState(currentHandle);
  const [availability, setAvailability] = useState<
    'checking' | 'available' | 'taken' | 'error'
  >('checking');
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(checkTimer.current ?? undefined), []);

  const handleChanged = handle !== currentHandle;
  const formatError = handleChanged ? validateHandleFormat(handle) : null;
  // Derived, not stored: only the async availability lookup needs state.
  const handleState = !handleChanged ? 'unchanged' : formatError ? 'invalid' : availability;

  // Debounced in the change handler rather than an effect. The RPC also treats a
  // handle released by someone else as taken, so what's offered here is exactly
  // what change_handle() will accept.
  function onHandleChange(text: string) {
    const next = text.trim().toLowerCase();
    setHandle(next);
    clearTimeout(checkTimer.current ?? undefined);
    if (next === currentHandle || validateHandleFormat(next)) return;
    setAvailability('checking');
    checkTimer.current = setTimeout(() => {
      isHandleAvailable(next)
        .then((ok) => setAvailability(ok ? 'available' : 'taken'))
        .catch(() => setAvailability('error'));
    }, 400);
  }

  async function pickAvatar() {
    if (ask('over')) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.9,
    });
    if (res.canceled || !res.assets?.length) return;
    setAvatarUri(res.assets[0].uri);
    setAvatarChanged(true);
  }

  async function save() {
    if (saving) return;
    const name = displayName.trim();
    if (!name) {
      setError('Display name is required.');
      return;
    }
    if (handleChanged && handleState !== 'available') {
      setError(
        handleState === 'checking'
          ? 'Still checking that handle — try again in a moment.'
          : 'Pick an available handle, or change it back.',
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // The photo may not pass the safety check, so it goes before anything is saved.
      const avatarUrl = avatarChanged && avatarUri ? await uploadProfilePhoto('avatar', avatarUri) : null;
      // Handle next: it's the one that can be rejected server-side (cooldown, or a
      // reservation), and failing it shouldn't leave the name/bio half-saved.
      if (handleChanged) {
        try {
          await changeHandle(handle);
        } catch (e) {
          void removeOldPhoto(avatarUrl); // not on the profile, and sent again next time
          throw e;
        }
      }
      const patch: { display_name: string; bio: string; avatar_url?: string } = {
        display_name: name,
        bio: bio.trim(),
      };
      if (avatarUrl) patch.avatar_url = avatarUrl;
      await updateOwnProfile(patch);
      if (avatarUrl) void removeOldPhoto(profile?.avatar_url);
      reload();
      router.back();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save changes.');
      setSaving(false);
    }
  }

  return (
    <ThemedView style={styles.fill}>
      <Stack.Screen options={{ headerShown: true, title: 'Edit profile' }} />
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <Pressable
            onPress={pickAvatar}
            style={styles.avatarWrap}
            accessibilityRole="button"
            accessibilityLabel="Change avatar">
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatar} contentFit="cover" />
            ) : (
              <View
                style={[
                  styles.avatar,
                  styles.avatarFallback,
                  { backgroundColor: theme.backgroundSelected },
                ]}>
                <ThemedText type="title">
                  {(displayName || '?').slice(0, 1).toUpperCase()}
                </ThemedText>
              </View>
            )}
            <View style={styles.avatarBadge}>
              <Ionicons name="camera" size={16} color="#fff" />
            </View>
          </Pressable>
          <ThemedText type="small" themeColor="textSecondary" style={styles.center}>
            Tap to change photo
          </ThemedText>

          <TextField
            label="Display name"
            value={displayName}
            onChangeText={setDisplayName}
            maxLength={NAME_MAX}
          />
          <View>
            <TextField
              label="Bio"
              value={bio}
              onChangeText={setBio}
              maxLength={BIO_MAX}
              multiline
              style={styles.bio}
              placeholder="Tell people about yourself"
            />
            <ThemedText type="small" themeColor="textSecondary" style={styles.counter}>
              {bio.length}/{BIO_MAX}
            </ThemedText>
          </View>

          <View>
            <TextField
              label="Handle"
              value={handle}
              onChangeText={onHandleChange}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={30}
              placeholder="yourname"
            />
            <ThemedText
              type="small"
              themeColor={handleState === 'available' ? 'success' : 'textSecondary'}
              style={[
                styles.handleHint,
                handleState === 'taken' || handleState === 'invalid' ? { color: theme.danger } : null,
              ]}>
              {
                {
                  unchanged:
                    'You can change this once every 30 days. Your old handle stays reserved to you, so existing @mentions still reach you.',
                  invalid: 'Handles are 3–30 characters: lowercase letters, numbers, underscore.',
                  checking: 'Checking…',
                  available: `@${handle} is available.`,
                  taken: `@${handle} is taken.`,
                  error: 'Could not check that handle. Try again.',
                }[handleState]
              }
            </ThemedText>
          </View>

          <View style={[styles.readonly, { borderColor: theme.border }]}>
            <ThemedText type="small" themeColor="textSecondary">
              Date of birth can&apos;t be changed.
            </ThemedText>
          </View>

          {error ? <FormMessage tone="error">{error}</FormMessage> : null}
          <Button title="Save" onPress={save} loading={saving} />
        </ScrollView>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: 20, gap: 16 },
  avatarWrap: { alignSelf: 'center' },
  avatar: { width: 96, height: 96, borderRadius: 48 },
  avatarFallback: { alignItems: 'center', justifyContent: 'center' },
  avatarBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: '#000',
    borderRadius: 999,
    padding: 6,
  },
  center: { textAlign: 'center' },
  bio: { minHeight: 72, textAlignVertical: 'top' },
  counter: { alignSelf: 'flex-end', marginTop: 4 },
  handleHint: { marginTop: 6 },
  readonly: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 12 },
});
