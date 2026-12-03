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
  continueVideo,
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
  'Say the five numbers on screen, to the selfie camera.',
  'Outside: the street sign or the shops next door.',
  'Your sign and front door.',
  'Go where only staff can: unlock the back door, or walk into the kitchen, office or stock room.',
  'Show something only the owner has: the till or card machine logged in, the keys, or the alarm panel.',
];

const SHOTS: Record<ProofSubject, string[]> = {
  company: [
    'Say the five numbers on screen, to the selfie camera.',
    'Show something only your business has: the office, letterhead or stock.',
  ],
  // A walkthrough, like Google asks for: where it is, then that you run it. A customer or a
  // worker could film the inside, so the last two steps ask for staff-only and owner-only things.
  claim: WALKTHROUGH,
  place: WALKTHROUGH,
  // One step: you look at the camera while you say them, so there's nothing to move on to.
  person: ['Look at the camera so we can see your face, and say the five numbers on screen clearly.'],
};

/** A business video is two clips: the numbers to the selfie camera, then the back camera. */
const twoClipsFor = (subject: ProofSubject) => subject !== 'person';
/** How long the camera gets to turn round between the clips. */
const FLIP_MS = 900;

type Clip = { started: Started; uri: string; mp4?: string; sent?: boolean };

type Stage = 'ready' | 'starting' | 'recording' | 'switching' | 'checking' | 'uploading' | 'retry';

/**
 * Records proof inside Phixr only: no gallery, recorded now. The numbers come from the server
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
  const twoClips = twoClipsFor(subject);
  const [facing, setFacing] = useState<'front' | 'back'>(subject === 'person' || twoClips ? 'front' : 'back');
  const [stage, setStage] = useState<Stage>('ready');
  const [started, setStarted] = useState<Started | null>(null);
  const [left, setLeft] = useState(VIDEO_SECONDS[subject]);
  // What's left when clip 2 starts, read outside render.
  const leftRef = useRef(left);
  useEffect(() => {
    leftRef.current = left;
  }, [left]);
  // Which shot they're on while recording (tap Next step as they go).
  const [step, setStep] = useState(0);
  const shots = SHOTS[subject];
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [camReady, setCamReady] = useState(false);
  const camera = useRef<CameraView>(null);
  // The clips once recorded. `mp4` and `sent` are kept, so trying again doesn't redo them.
  const take = useRef<Clip[] | null>(null);
  const cancelled = useRef(false);
  // Next step on the numbers step ends clip 1 so the camera can turn round.
  const toClipTwo = useRef(false);
  const focused = useIsFocused();

  // Leaving the app mid-take ends it: one unbroken take.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s !== 'active' && (stage === 'recording' || stage === 'switching')) {
        cancelled.current = true;
        camera.current?.stopRecording();
      }
    });
    return () => sub.remove();
  }, [stage]);

  useEffect(() => {
    if (stage !== 'recording' && stage !== 'switching') return;
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(t);
  }, [stage]);

  const send = async () => {
    const clips = take.current;
    if (!clips) return;
    setStage('uploading');
    setError(null);
    setProgress(0);
    try {
      for (const [i, c] of clips.entries()) {
        c.mp4 ??= await prepareVideo(c.uri, (p) => setProgress((i + p) / clips.length));
      }
      // Clip 2 first: clip 1 only shows as sent once both have arrived.
      for (const c of [...clips].reverse()) {
        if (c.sent) continue;
        await uploadVideo(c.started, c.mp4!);
        c.sent = true;
      }
      take.current = null;
      notify('Video sent', 'The Phixr team will look at it with the rest of your request.');
      router.back();
    } catch (e) {
      setError(proofError(e));
      setStage('retry');
    }
  };

  const recordClip = (seconds: number) =>
    camera.current!.recordAsync({
      maxDuration: Math.max(5, seconds),
      ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
    });

  const record = async () => {
    if (stage !== 'ready' || !camera.current) return;
    setStage('starting');
    setError(null);
    cancelled.current = false;
    toClipTwo.current = false;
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
      const first = await recordClip(VIDEO_SECONDS[subject]);
      if (cancelled.current || !first?.uri) throw new Error('stopped');
      if (!toClipTwo.current) {
        // One clip: a person's video, or the time ran out on the numbers step.
        setStage('checking');
        await videoRecorded(s.id, atPlace ? await getCurrentCoords() : null);
        take.current = [{ started: s, uri: first.uri }];
        await send();
        return;
      }
      // Clip 2: the camera turns round and carries on, within seconds.
      setStage('switching');
      await videoRecorded(s.id, null);
      const s2 = await continueVideo(s, null);
      setFacing('back');
      await new Promise((r) => setTimeout(r, FLIP_MS));
      if (cancelled.current || !camera.current) throw new Error('stopped');
      setStep(1);
      setStage('recording');
      const second = await recordClip(leftRef.current);
      if (cancelled.current || !second?.uri) throw new Error('stopped');
      setStage('checking');
      await videoRecorded(s2.id, atPlace ? await getCurrentCoords() : null);
      take.current = [
        { started: s, uri: first.uri },
        { started: s2, uri: second.uri },
      ];
      await send();
    } catch (e) {
      take.current = null;
      setError(
        e instanceof Error && e.message === 'stopped'
          ? 'The recording stopped. Start again for a new set of numbers.'
          : proofError(e),
      );
      setStarted(null);
      setFacing(subject === 'person' || twoClips ? 'front' : 'back');
      setStage('ready');
    }
  };

  const nextStep = () => {
    if (twoClips && step === 0) {
      toClipTwo.current = true;
      camera.current?.stopRecording();
      return;
    }
    setStep((n) => n + 1);
  };

  const finish = async () => {
    const sure = await confirm(
      'Finish recording?',
      'Have you shown everything? Once you finish, the video is sent and you can’t add to it.',
      'Finish and send',
      false,
      'Keep recording',
    );
    if (sure) camera.current?.stopRecording();
  };

  const leave = async () => {
    if (stage === 'recording' || stage === 'switching') {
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
  const turning = stage === 'switching';
  return (
    <ThemedView style={[styles.fill, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }]}>
      {header}
      <View style={styles.preview}>
        {focused && (stage === 'ready' || stage === 'starting' || live || turning) ? (
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing={facing}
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
        {turning ? (
          <View style={styles.numbers}>
            <ThemedText type="smallBold" style={styles.numbersHint}>
              Turning the camera round…
            </ThemedText>
          </View>
        ) : null}
        {live && step === 0 && started?.numbers ? (
          <View style={styles.numbers} accessible accessibilityLabel={`Say these numbers: ${started.numbers}`}>
            <ThemedText type="small" style={styles.numbersHint}>
              Say these numbers
            </ThemedText>
            <ThemedText type="subtitle" style={styles.numbersText}>
              {started.numbers}
            </ThemedText>
          </View>
        ) : null}
        {live || turning ? (
          <View style={styles.timer}>
            <ThemedText type="smallBold" style={styles.numbersHint}>
              {left}s left
            </ThemedText>
          </View>
        ) : null}
        {(live || turning) && shots.length > 1 ? (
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
        ) : live || turning ? (
          // While recording: just the step you're on, big, and what comes next. A list
          // here scrolled up under the camera and hid its top line (Saj, 3 December).
          <View style={styles.now} accessibilityLiveRegion="polite">
            <ThemedText type="default" style={styles.nowText}>
              {turning ? 'Turning the camera round…' : shots[step]}
            </ThemedText>
            {!turning && step < shots.length - 1 ? (
              <ThemedText type="small" themeColor="textSecondary">
                Next: {shots[step + 1]}
              </ThemedText>
            ) : null}
          </View>
        ) : (
          <>
            <ThemedText type="smallBold">{params.name ? `Video for ${params.name}` : 'Your video'}</ThemedText>
            {shots.map((s, i) => (
              <ThemedText key={s} type="small" themeColor="textSecondary">
                {i + 1}. {s}
              </ThemedText>
            ))}
            {twoClips ? (
              <ThemedText type="small" themeColor="textSecondary">
                Step 1 uses the selfie camera. When you tap Next step, the camera turns round.
              </ThemedText>
            ) : null}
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
            <Button title="Next step" onPress={nextStep} />
          ) : (
            <Button title="Finish" onPress={() => void finish()} />
          )
        ) : stage === 'retry' ? (
          <Button title="Try sending again" onPress={send} />
        ) : stage === 'ready' || stage === 'starting' ? (
          <Button title="Start recording" onPress={record} loading={stage === 'starting'} disabled={!camReady} />
        ) : null}
        {stage === 'ready' || live || turning || stage === 'retry' ? (
          <Button title={live || turning ? 'Stop and start again' : 'Cancel'} variant="secondary" onPress={() => void leave()} />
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
  // A clear gap under the camera, so the text never looks tucked behind it.
  panel: { flexGrow: 0, maxHeight: 210, marginTop: 10 },
  panelContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 12, gap: 6 },
  now: { gap: 6 },
  nowText: { fontWeight: '700', fontSize: 18, lineHeight: 24 },
  actions: { paddingHorizontal: 16, gap: 10 },
});
