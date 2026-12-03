import { CameraView, useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { Stack, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { FormMessage } from '@/components/ui/form-message';
import { BRAND } from '@/constants/config';
import { useTheme } from '@/hooks/use-theme';
import { confirm, notify } from '@/lib/confirm';
import { getCurrentCoords } from '@/lib/location';
import {
  beginVideo,
  prepareVideo,
  proofError,
  uploadVideo,
  videoRecorded,
  VIDEO_SECONDS,
  type ProofSubject,
  type Started,
} from '@/lib/proof';
import { useAndroidBack } from '@/lib/use-android-back';

const WALKTHROUGH = [
  'Say the five numbers on screen.',
  'Outside: the street sign or the shops next door.',
  'Your sign and front door.',
  'Go where only staff can: unlock the back door, or walk into the kitchen, office or stock room.',
  'Show something only the owner has: the till or card machine logged in, the keys, or the alarm panel.',
];

const SHOTS: Record<ProofSubject, string[]> = {
  company: ['Say the five numbers on screen.', 'Show something only your business has: the office, letterhead or stock.'],
  // A walkthrough, like Google asks for: where it is, then that you run it. A customer or a
  // worker could film the inside, so the last two steps ask for staff-only and owner-only things.
  claim: WALKTHROUGH,
  place: WALKTHROUGH,
  // One step: you look at the camera while you say them, so there's nothing to move on to.
  person: ['Look at the camera so we can see your face, and say the five numbers on screen clearly.'],
};

type Stage = 'ready' | 'starting' | 'recording' | 'checking' | 'uploading' | 'retry';

/**
 * Records proof inside Phixr only: no gallery, one take. The numbers come from the server
 * as recording starts, and it must be finished within minutes of that.
 */
export default function RecordProofScreen() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ subject?: string; id?: string; name?: string }>();
  const subject = (['company', 'claim', 'place', 'person'].includes(params.subject ?? '') ? params.subject : 'company') as ProofSubject;
  const subjectId = typeof params.id === 'string' && params.id ? params.id : null;
  const atPlace = subject === 'claim' || subject === 'place';

  const [camPerm, requestCam] = useCameraPermissions();
  const [micPerm, requestMic] = useMicrophonePermissions();
  const [stage, setStage] = useState<Stage>('ready');
  const [started, setStarted] = useState<Started | null>(null);
  const [left, setLeft] = useState(VIDEO_SECONDS[subject]);
  // Which shot they're on while recording (tap Next step as they go).
  const [step, setStep] = useState(0);
  const shots = SHOTS[subject];
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [camReady, setCamReady] = useState(false);
  const camera = useRef<CameraView>(null);
  // `mp4` is kept once made, so trying again doesn't compress it again.
  const take = useRef<{ started: Started; uri: string; mp4?: string } | null>(null);
  const cancelled = useRef(false);
  const focused = useIsFocused();

  // Leaving the app mid-take ends it: one unbroken take.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active' && stage === 'recording') {
        cancelled.current = true;
        camera.current?.stopRecording();
      }
    });
    return () => sub.remove();
  }, [stage]);

  useEffect(() => {
    if (stage !== 'recording') return;
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [stage]);

  const send = async () => {
    if (!take.current) return;
    setStage('uploading');
    setError(null);
    setProgress(0);
    try {
      const t = take.current;
      t.mp4 ??= await prepareVideo(t.uri, setProgress);
      await uploadVideo(t.started, t.mp4);
      take.current = null;
      notify('Video sent', 'The Phixr team will look at it with the rest of your request.');
      router.back();
    } catch (e) {
      setError(proofError(e));
      setStage('retry');
    }
  };

  const record = async () => {
    if (stage !== 'ready' || !camera.current) return;
    setStage('starting');
    setError(null);
    cancelled.current = false;
    let s: Started;
    try {
      // Asked only for a place, to compare with the place. The position isn't kept.
      const at = atPlace ? await getCurrentCoords() : null;
      s = await beginVideo(subject, subjectId, at);
    } catch (e) {
      setError(proofError(e));
      setStage('ready');
      return;
    }
    setStarted(s);
    setStep(0);
    setLeft(VIDEO_SECONDS[subject]);
    setStage('recording');
    try {
      const video = await camera.current.recordAsync({
        maxDuration: VIDEO_SECONDS[subject],
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      });
      if (cancelled.current || !video?.uri) throw new Error('stopped');
      setStage('checking');
      await videoRecorded(s.id, atPlace ? await getCurrentCoords() : null);
      take.current = { started: s, uri: video.uri };
      await send();
    } catch (e) {
      take.current = null;
      setError(
        e instanceof Error && e.message === 'stopped'
          ? 'The recording stopped. Start again for a new set of numbers.'
          : proofError(e),
      );
      setStarted(null);
      setStage('ready');
    }
  };

  const leave = async () => {
    if (stage === 'recording') {
      cancelled.current = true;
      camera.current?.stopRecording();
      return;
    }
    if (stage === 'uploading' || stage === 'checking' || stage === 'starting') return;
    if (stage === 'retry' && !(await confirm('Leave without sending?', 'You’d have to record it again.', 'Leave'))) return;
    router.back();
  };
  useAndroidBack(focused && stage !== 'ready', () => void leave());

  const header = <Stack.Screen options={{ headerShown: false, gestureEnabled: stage === 'ready' }} />;

  if (!camPerm || !micPerm) {
    return (
      <ThemedView style={styles.center}>
        {header}
        <ActivityIndicator color={theme.textSecondary} />
      </ThemedView>
    );
  }

  if (!camPerm.granted || !micPerm.granted) {
    const blocked = (!camPerm.granted && !camPerm.canAskAgain) || (!micPerm.granted && !micPerm.canAskAgain);
    return (
      <ThemedView style={styles.center}>
        {header}
        <ThemedText type="subtitle" style={styles.centerText}>
          Camera and microphone
        </ThemedText>
        <ThemedText type="default" themeColor="textSecondary" style={styles.centerText}>
          We need both to record your video. They&apos;re only used while you record.
        </ThemedText>
        <Button
          title={blocked ? 'Open Settings' : 'Allow'}
          onPress={async () => {
            if (blocked) return void Linking.openSettings();
            await requestCam();
            await requestMic();
          }}
        />
        <Button title="Not now" variant="secondary" onPress={() => router.back()} />
      </ThemedView>
    );
  }

  const live = stage === 'recording';
  return (
    <ThemedView style={[styles.fill, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
      {header}
      <View style={styles.preview}>
        {focused && (stage === 'ready' || stage === 'starting' || live) ? (
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing={subject === 'person' ? 'front' : 'back'}
            mode="video"
            videoQuality="720p"
            videoBitrate={3_000_000}
            onCameraReady={() => setCamReady(true)}
          />
        ) : (
          <View style={styles.center}>
            <ActivityIndicator color="#fff" />
          </View>
        )}
        {live && started?.numbers ? (
          <View style={styles.numbers} accessible accessibilityLabel={`Say these numbers: ${started.numbers}`}>
            <ThemedText type="small" style={styles.numbersHint}>
              Say these numbers
            </ThemedText>
            <ThemedText type="subtitle" style={styles.numbersText}>
              {started.numbers}
            </ThemedText>
          </View>
        ) : null}
        {live ? (
          <View style={styles.timer}>
            <ThemedText type="smallBold" style={styles.numbersHint}>
              {left}s left
            </ThemedText>
          </View>
        ) : null}
        {live && shots.length > 1 ? (
          <View style={styles.stepBadge}>
            <ThemedText type="smallBold" style={styles.numbersHint}>
              Step {step + 1} of {shots.length}
            </ThemedText>
          </View>
        ) : null}
      </View>

      <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent}>
        {stage === 'uploading' || stage === 'checking' ? (
          <ThemedText type="default">
            Sending your video{progress > 0 && progress < 1 ? ` · ${Math.round(progress * 100)}%` : ''}. Keep Phixr open.
          </ThemedText>
        ) : (
          <>
            <ThemedText type="smallBold">{params.name ? `Video for ${params.name}` : 'Your video'}</ThemedText>
            {shots.map((s, i) => {
              const now = live && i === step;
              const done = live && i < step;
              return (
                <ThemedText
                  key={s}
                  type={now ? 'smallBold' : 'small'}
                  themeColor={now ? undefined : 'textSecondary'}
                  accessibilityState={{ selected: now }}>
                  {done ? '✓' : `${i + 1}.`} {s}
                </ThemedText>
              );
            })}
            {subject !== 'person' ? (
              <ThemedText type="small" themeColor="textSecondary">
                Don&apos;t film customers, cards or ID.
              </ThemedText>
            ) : null}
          </>
        )}
        {error ? <FormMessage tone="error">{error}</FormMessage> : null}
      </ScrollView>

      <View style={styles.actions}>
        {/* One button that moves on: "Next step" until the last step, then "Finish". */}
        {live ? (
          step < shots.length - 1 ? (
            <Button title="Next step" onPress={() => setStep((n) => n + 1)} />
          ) : (
            <Button title="Finish" onPress={() => camera.current?.stopRecording()} />
          )
        ) : stage === 'retry' ? (
          <Button title="Try sending again" onPress={send} />
        ) : stage === 'ready' || stage === 'starting' ? (
          <Button title="Start recording" onPress={record} loading={stage === 'starting'} disabled={!camReady} />
        ) : null}
        {stage === 'ready' || live || stage === 'retry' ? (
          <Button title={live ? 'Stop and start again' : 'Cancel'} variant="secondary" onPress={() => void leave()} />
        ) : null}
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24 },
  centerText: { textAlign: 'center' },
  preview: { flex: 1, marginHorizontal: 12, borderRadius: 18, overflow: 'hidden', backgroundColor: '#000' },
  numbers: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    alignItems: 'center',
    gap: 2,
    backgroundColor: 'rgba(0,0,0,0.65)',
    borderRadius: 14,
    padding: 12,
  },
  numbersHint: { color: '#fff' },
  numbersText: { color: BRAND.accent, letterSpacing: 2 },
  stepBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  timer: {
    position: 'absolute',
    top: 12,
    right: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  panel: { flexGrow: 0, maxHeight: 210 },
  panelContent: { padding: 16, gap: 6 },
  actions: { paddingHorizontal: 16, gap: 10 },
});
