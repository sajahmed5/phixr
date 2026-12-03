import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { TagPicker, type SelectedTag } from '@/components/compose/tag-picker';
import { ReportFab } from '@/components/report-issue';
import { PostAnalyticsCard } from '@/components/profile/post-analytics-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { TextField } from '@/components/ui/text-field';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { useAuth } from '@/lib/auth-context';
import { mediaSource } from '@/lib/media';
import { getPostForEdit, updatePost, type EditablePost } from '@/lib/posts';
import { useKeepFocusedVisible } from '@/lib/use-keep-focused-visible';
import { useKeyboardHeight } from '@/lib/use-keyboard-height';

const CAPTION_MAX = 2200;
const ALT_MAX = 1000;

export default function EditPostScreen() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  // A private account's posts are followers-only; there's no "Everyone" to switch to.
  const isPrivate = useAuth().profile?.is_private === true;
  const keyboard = useKeyboardHeight();
  const scrollRef = useRef<ScrollView>(null);
  const { reveal, scrollProps } = useKeepFocusedVisible(scrollRef);

  const [post, setPost] = useState<EditablePost | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [caption, setCaption] = useState('');
  const [altText, setAltText] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private' | 'groups'>('public');
  const [tags, setTags] = useState<SelectedTag[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setLoadError(false);
    try {
      const p = await getPostForEdit(id);
      setPost(p);
      setCaption(p.caption);
      setAltText(p.alt_text);
      setVisibility(p.visibility);
      setTags(p.tags);
    } catch {
      setLoadError(true);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function save() {
    if (!id || tags.length === 0 || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await updatePost(id, { caption, altText, visibility, tags });
      router.back();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Could not save changes.');
      setSaving(false);
    }
  }

  if (loadError) {
    return (
      <ThemedView style={styles.center}>
        <FormMessage tone="error">Couldn&apos;t load this post.</FormMessage>
        <Button title="Retry" variant="secondary" onPress={load} />
      </ThemedView>
    );
  }
  if (!post) {
    return (
      <ThemedView style={styles.center}>
        <ActivityIndicator color={BRAND.accent} />
      </ThemedView>
    );
  }

  return (
    <ThemedView style={styles.fill}>
      {/* Lift the form and the button bar above the keyboard, the same way the post
          composer does (KeyboardAvoidingView mis-measures inside this sheet-style modal
          and left the Tags box under the keyboard). */}
      <View style={[styles.fill, { paddingBottom: keyboard }]}>
        <ScrollView
          ref={scrollRef}
          {...scrollProps}
          contentContainerStyle={[styles.content, { paddingBottom: 24 }]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive">
          <Image source={mediaSource(post.preview_url)} style={styles.preview} contentFit="cover" />
          <ThemedText type="small" themeColor="textSecondary">
            The media can&apos;t be changed — edit the details below.
          </ThemedText>

          <PostAnalyticsCard postId={id} />

          <View>
            <TextField
              label="Caption"
              placeholder="Write a caption…"
              multiline
              value={caption}
              maxLength={CAPTION_MAX}
              onChangeText={setCaption}
              style={styles.multiline}
            />
            <ThemedText type="small" themeColor="textSecondary" style={styles.counter}>
              {caption.length}/{CAPTION_MAX}
            </ThemedText>
          </View>

          <View>
            <TextField
              label="Alt text (optional)"
              placeholder="Describe the media for screen readers"
              multiline
              value={altText}
              maxLength={ALT_MAX}
              onChangeText={setAltText}
              style={styles.multiline}
            />
            <ThemedText type="small" themeColor="textSecondary" style={styles.counter}>
              {altText.length}/{ALT_MAX}
            </ThemedText>
          </View>

          <View style={[styles.toggleRow, { borderColor: theme.border }]}>
            <View style={styles.toggleText}>
              <ThemedText type="smallBold">
                {visibility === 'groups'
                  ? 'Shared with your groups'
                  : isPrivate
                    ? 'Followers only'
                    : 'Private post'}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {visibility === 'groups'
                  ? 'Only followers in the groups you chose can see it. This can’t be changed after posting.'
                  : isPrivate
                    ? 'Your account is private, so only your accepted followers can see it.'
                    : 'Only your accepted followers can see it. Changes take effect immediately.'}
              </ThemedText>
            </View>
            {visibility === 'groups' || isPrivate ? null : (
              <Switch
                value={visibility === 'private'}
                onValueChange={(v) => setVisibility(v ? 'private' : 'public')}
                trackColor={{ true: BRAND.accent }}
              />
            )}
          </View>

          <TagPicker
            analysing={false}
            visionSuggestions={[]}
            geoSuggestions={[]}
            selected={tags}
            onChange={setTags}
            onInputFocus={reveal}
          />

          {saveError ? <FormMessage tone="error">{saveError}</FormMessage> : null}
        </ScrollView>

        <View
          style={[
            styles.saveBar,
            {
              // No home-indicator gap while the keyboard is up (it covers that area).
              paddingBottom: keyboard > 0 ? 12 : insets.bottom + 12,
              borderTopColor: theme.border,
              backgroundColor: theme.background,
            },
          ]}>
          {/* While typing, this is just "Done" (closes the keyboard), so a tap meant for
              the keyboard can't save by accident. */}
          {keyboard > 0 ? (
            <Button title="Done" variant="secondary" onPress={Keyboard.dismiss} />
          ) : (
            <Button
              title="Save changes"
              onPress={save}
              loading={saving}
              disabled={tags.length === 0}
            />
          )}
        </View>
      </View>
      {/* This route is presented as a modal, which iOS puts in its own container —
          the app-wide button can't reach it. */}
      <ReportFab />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 },
  content: { padding: 16, gap: 18 },
  preview: { width: '100%', aspectRatio: 4 / 5, borderRadius: 16, backgroundColor: '#000' },
  multiline: { minHeight: 72, textAlignVertical: 'top' },
  counter: { alignSelf: 'flex-end', marginTop: 4 },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 14,
    gap: 12,
  },
  toggleText: { flex: 1, gap: 2 },
  saveBar: {
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
