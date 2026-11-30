import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo } from 'react';
import { Platform } from 'react-native';

import { MediaEditor } from '@/components/media-editor/media-editor';
import { useAuth } from '@/lib/auth-context';
import type { ExportedMedia } from '@/lib/media-editor';
import type { PickedMedia } from '@/lib/upload';
import type { VideoOverlay } from '@/lib/video-overlays';
import { useUpload } from '@/lib/upload-manager';
import { trimFromParams } from '@/lib/video-trim';

/**
 * Shared media-editor step for images, used by BOTH the post and story flows (via the
 * `target` param). On Done the burned-in JPEG replaces the original and continues to the
 * matching flow; the original capture is never uploaded or retained.
 */
export default function EditScreen() {
  const router = useRouter();
  const { profile } = useAuth();
  const { begin } = useUpload();
  const { uri, target, type, w, h, lat, lon, from, to } = useLocalSearchParams<{
    uri: string;
    target?: string;
    type?: string;
    w?: string;
    h?: string;
    lat?: string;
    lon?: string;
    /** The part of a video to keep (app/trim). */
    from?: string;
    to?: string;
  }>();
  const isVideo = type === 'video';
  const trim = useMemo(() => trimFromParams(from, to), [from, to]);
  const aspect = w && h && Number(h) > 0 ? Number(w) / Number(h) : undefined;

  // Video Done: the chosen part of the file uploads as it is; the overlays ride along as data
  // and are drawn over the player at playback.
  const onDoneVideo = useCallback(
    (overlays: VideoOverlay[]) => {
      const picked: PickedMedia = {
        uri,
        type: 'video',
        mime: 'video/mp4',
        fileName: 'capture.mp4',
        ...(aspect && w ? { width: Number(w), height: Number(h) } : {}),
        ...(trim ? { trim } : {}),
      };
      begin(picked, { visibility: profile?.is_private ? 'private' : 'public' }, [], overlays);
      router.replace('/compose');
    },
    [uri, aspect, w, h, trim, begin, profile?.is_private, router],
  );

  const onDone = useCallback(
    (media: ExportedMedia) => {
      const picked: PickedMedia = {
        uri: media.uri,
        type: 'image',
        mime: 'image/jpeg',
        fileName: 'edited.jpg',
        width: media.width,
        height: media.height,
        // Editing makes a new file without it.
        ...(lat && lon ? { gps: { latitude: Number(lat), longitude: Number(lon) } } : {}),
      };
      if (target === 'story') {
        router.replace({ pathname: '/story/create', params: { uri: media.uri, type: 'image' } });
        return;
      }
      begin(picked, { visibility: profile?.is_private ? 'private' : 'public' });
      router.replace('/compose');
    },
    [target, begin, profile?.is_private, router, lat, lon],
  );

  // The editor is Skia-based and isn't wired for web (CanvasKit), so on web we pass the
  // original image straight through to the post/story flow — capture/upload still work,
  // just without in-app editing. Belt-and-suspenders: the camera also skips this route on
  // web, so this only fires if something reaches /edit anyway (e.g. a cached bundle).
  useEffect(() => {
    if (Platform.OS !== 'web' || !uri) return;
    if (isVideo) {
      const picked: PickedMedia = { uri, type: 'video', mime: 'video/mp4', fileName: 'upload.mp4' };
      begin(picked, { visibility: profile?.is_private ? 'private' : 'public' });
      router.replace('/compose');
      return;
    }
    if (target === 'story') {
      router.replace({ pathname: '/story/create', params: { uri, type: 'image' } });
      return;
    }
    const picked: PickedMedia = { uri, type: 'image', mime: 'image/jpeg', fileName: 'upload.jpg' };
    begin(picked, { visibility: profile?.is_private ? 'private' : 'public' });
    router.replace('/compose');
  }, [uri, target, isVideo, begin, profile?.is_private, router]);

  if (Platform.OS === 'web') return null;

  return (
    <MediaEditor
      uri={uri}
      mediaType={isVideo ? 'video' : 'image'}
      mediaAspect={aspect}
      trim={trim}
      onDone={onDone}
      onDoneVideo={onDoneVideo}
      onCancel={() => router.back()}
    />
  );
}
