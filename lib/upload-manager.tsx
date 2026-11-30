import * as Crypto from 'expo-crypto';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Platform } from 'react-native';

import { isBusinessProfile } from '@/lib/account-type';
import { registerSwitchFlusher } from '@/lib/accounts';
import { trackFirst } from '@/lib/analytics';
import type { VideoOverlay } from '@/lib/video-overlays';
import { useAuth } from '@/lib/auth-context';
import { dismissCameraCoach } from '@/lib/coach-marks';
import { isOnline, isPermanentServerError } from '@/lib/connectivity';
import { useOutbox } from '@/lib/outbox-provider';
import { takePendingPlace, type PlaceRef } from '@/lib/pending-place';
import { discardSavedPost, keepPostOnPhone } from '@/lib/saved-post';
import { supabase } from '@/lib/supabase';
import {
  createPost,
  UploadFailed,
  uploadToPipeline,
  UploadRejected,
  type PickedMedia,
  type PipelineResult,
} from '@/lib/upload';

// One composition in flight. Lives above the navigator so it survives leaving the
// compose screen — the upload keeps going in the background and the app-wide banner
// reports progress / completion.
export type Draft = {
  caption: string;
  altText: string;
  visibility: 'public' | 'private' | 'groups';
  /** Audience groups when visibility is 'groups' (Part 4A). */
  groupIds: string[];
  attachLocation: boolean;
  /** Coarse cell to store when attachLocation is on — from the photo's EXIF or the device.
   *  null falls back to the pipeline's media cell (if any). */
  locationCell: string | null;
  /** Human-readable place, for the compose UI only (never stored). */
  locationLabel: string | null;
  /** The picked place's provider identity — the post is linked to that venue
   *  once it lands, so it shows on the map as the place (Stage 2). */
  placeRef?: PlaceRef | null;
  tags: { name: string; source: 'user' | 'vision' | 'geo' }[];
  /** Paid-partnership brand handle (Part 9A). Declared right after the post
   *  lands; the label is then permanent for the post's lifetime. */
  partnerBrand: string | null;
};

type PipelinePhase = 'uploading' | 'ready' | 'rejected' | 'failed';

export type Composition = {
  id: string;
  /** Unique per begin() — a continued saved post keeps its id but gets a new run. */
  run: number;
  /** The post's id, made on the phone: a retry finds the post it already created. */
  postId: string;
  /** The account it was started under; it's never posted from another. */
  ownerId: string | null;
  /** Continued from a post kept on the phone (its draft is the user's, not defaults). */
  restored: boolean;
  media: PickedMedia;
  /** Carousel extras (items 2..5); empty for a single-media post. */
  extras: PickedMedia[];
  /** Video text/sticker overlays from the editor, drawn at playback (empty for photos,
   *  whose overlays are burned into the exported image). */
  overlays: VideoOverlay[];
  progress: number; // 0..1 across ALL items
  phase: PipelinePhase;
  result: PipelineResult | null;
  extraResults: PipelineResult[];
  /** Items already through the pipeline, so a retry carries on from there. */
  uploaded: PipelineResult[];
  rejection: string | null; // adult-scan rejection message
  uploadError: string | null; // failure message
  /** True when the failure was the connection (or a server hiccup), so the composition
   *  can be handed to the offline outbox instead of being lost. */
  uploadRetryable: boolean;
  /** Over the hourly upload limit: not tried again by itself. */
  uploadLimited: boolean;
  draft: Draft;
  submitRequested: boolean; // user tapped Post before the upload finished
  posting: boolean;
  postedId: string | null;
  postError: string | null;
};

type UploadContextValue = {
  composition: Composition | null;
  /** Start a new composition from picked/captured media (+ optional carousel extras).
   *  `restore` continues a post kept on the phone (lib/saved-post): same id, its draft. */
  begin: (
    media: PickedMedia,
    defaults: { visibility: 'public' | 'private' | 'groups' },
    extras?: PickedMedia[],
    overlays?: VideoOverlay[],
    restore?: { id: string; draft: Draft },
  ) => void;
  updateDraft: (patch: Partial<Draft>) => void;
  /** Retry a failed upload — keeps the draft (no re-entering caption/tags). */
  retryUpload: () => void;
  /** Post now if ready, else post automatically once the upload finishes. */
  submit: () => void;
  /** Clear the composition (discard, or after the user acknowledges completion). With
   *  `run`, only if that composition is still the current one. */
  clear: (run?: number) => void;
  /** No connection: hand the composition to the offline outbox, which posts it (or saves
   *  it to Drafts) once the signal returns, and clear the composer. */
  queueOffline: (intent: 'post' | 'draft') => void;
};

const UploadContext = createContext<UploadContextValue | undefined>(undefined);

let counter = 0;
const nextId = () => `comp_${Date.now()}_${counter++}`;
let runCounter = 0;

export function UploadManagerProvider({ children }: { children: ReactNode }) {
  const { user, profile } = useAuth();
  const { enqueuePost } = useOutbox();
  const isBusiness = isBusinessProfile(profile);
  const [composition, setComposition] = useState<Composition | null>(null);
  const ref = useRef<Composition | null>(null);
  /** Stop the upload; or leave it running for the outbox, which joins it. */
  const abortRef = useRef<((handOver?: boolean) => void) | null>(null);
  /** The run being posted right now, so a second tap does nothing. */
  const postingRun = useRef<number | null>(null);

  const set = useCallback((updater: (c: Composition) => Composition) => {
    setComposition((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      ref.current = next;
      return next;
    });
  }, []);

  const toOutbox = useCallback(
    (c: Composition, intent: 'post' | 'draft') => {
      enqueuePost({
        id: c.postId,
        intent,
        media: [c.media, ...c.extras],
        // Keep whatever already made it through the pipeline so it isn't uploaded twice.
        results: c.result ? [c.result, ...c.extraResults] : c.uploaded,
        draft: c.draft,
        overlays: c.overlays,
      });
      // The outbox has its own copy now, so a "saved for later" copy of this post goes.
      if (c.ownerId) void discardSavedPost(c.ownerId, c.id);
    },
    [enqueuePost],
  );

  const queueOffline = useCallback(
    (intent: 'post' | 'draft') => {
      const c = ref.current;
      if (!c) return;
      toOutbox(c, intent);
      abortRef.current?.(true);
      abortRef.current = null;
      ref.current = null;
      setComposition(null);
    },
    [toOutbox],
  );

  const doSubmit = useCallback(async () => {
    const c = ref.current;
    if (!c || !c.result || c.posting || c.postedId) return;
    if (postingRun.current === c.run) return;
    postingRun.current = c.run;
    // Only touches the composer while this post is still the one in it.
    const mine = (change: (x: Composition) => Composition) => set((x) => (x.run === c.run ? change(x) : x));
    mine((x) => ({ ...x, posting: true, postError: null }));
    try {
      // Part 11: a composition begun under one account must never publish under another.
      // Read from the phone: no connection says nothing about who is signed in.
      const now = (await supabase.auth.getSession()).data.session?.user.id;
      if (now && c.ownerId && now !== c.ownerId) {
        mine((x) => ({ ...x, posting: false, postError: 'Started on your other account. Switch back to post it.' }));
        return;
      }
      const id = await createPost({
        id: c.postId,
        result: c.result,
        gps: c.media.gps,
        extras: c.extraResults,
        caption: c.draft.caption,
        altText: c.draft.altText,
        visibility: c.draft.visibility,
        groupIds: c.draft.groupIds,
        attachLocation: c.draft.attachLocation,
        locationCell: c.draft.locationCell,
        locationLabel: c.draft.locationLabel,
        placeRef: c.draft.placeRef,
        tags: c.draft.tags,
        overlays: c.overlays,
      });
      // Paid partnership (Part 9A): declare straight after the post lands so
      // the ASA disclosure label is live from the start. The post itself has
      // succeeded — a declare failure is surfaced, not fatal.
      if (c.draft.partnerBrand?.trim()) {
        try {
          const { declarePartnership } = await import('@/lib/partnerships');
          await declarePartnership(id, c.draft.partnerBrand.trim());
        } catch (e) {
          const { Alert } = await import('react-native');
          Alert.alert(
            'Partnership label failed',
            e instanceof Error ? e.message : 'Could not add the paid-partnership label.',
          );
        }
      }
      if (c.ownerId) void trackFirst(c.ownerId, 'first_post'); // milestone only, no post id/media
      void dismissCameraCoach(); // first post made → the camera nudge is no longer needed
      mine((x) => ({ ...x, posting: false, postedId: id }));
      // Posted: the copies kept in case it wasn't are no longer needed.
      if (c.ownerId) void discardSavedPost(c.ownerId, c.id);
      void import('@/lib/drafts').then((d) => d.clearAutosave('post')).catch(() => {});
    } catch (e) {
      // Weak or lost signal: the media is already processed, so the outbox only has to
      // publish it. It uses the same post id, so it can't be posted twice.
      if (!isPermanentServerError(e) && (!isOnline() || isConnectionError(e))) {
        if (ref.current?.run === c.run) queueOffline('post');
        else toOutbox(c, 'post');
        return;
      }
      // Replaced by another post meanwhile: kept in Drafts' waiting list, not lost.
      if (ref.current?.run !== c.run) {
        toOutbox(c, 'post');
        return;
      }
      mine((x) => ({
        ...x,
        posting: false,
        postError: (e as { message?: string })?.message || 'Could not post.',
      }));
    } finally {
      if (postingRun.current === c.run) postingRun.current = null;
    }
  }, [set, queueOffline, toOutbox]);

  const runPipeline = useCallback(
    (id: string) => {
      const c = ref.current;
      if (!c || c.id !== id) return;
      const run = c.run;
      const current = () => ref.current?.run === run;
      let cancel: (() => void) | null = null;
      const aborter = {
        aborted: false,
        onAbort: (cb: () => void) => {
          cancel = cb;
        },
      };
      abortRef.current = (handOver) => {
        aborter.aborted = true;
        if (!(handOver && c.media.jobId)) cancel?.();
      };
      // Upload every item through the pipeline sequentially (cover first), reporting
      // combined progress. One rejected item rejects the whole composition.
      const items = [c.media, ...c.extras];
      const total = items.length;
      (async () => {
        try {
          const results: PipelineResult[] = [...c.uploaded];
          for (let i = results.length; i < total; i++) {
            if (!current()) return; // replaced/cleared mid-flight
            const result = await uploadToPipeline(
              items[i],
              (frac) => set((x) => (x.run === run ? { ...x, progress: (i + frac) / total } : x)),
              aborter,
            );
            results.push(result);
            const soFar = [...results];
            set((x) => (x.run === run ? { ...x, uploaded: soFar } : x));
          }
          if (!current()) return;
          set((x) =>
            x.run === run
              ? { ...x, phase: 'ready', result: results[0], extraResults: results.slice(1), progress: 1 }
              : x,
          );
          // If the user already asked to post, complete it now.
          if (ref.current?.submitRequested) void doSubmit();
        } catch (err) {
          if (!current()) return;
          if (err instanceof UploadRejected) {
            set((x) =>
              x.run === run
                ? { ...x, phase: 'rejected', rejection: rejectionMessage(err.message) }
                : x,
            );
          } else {
            const retryable = !(err instanceof UploadFailed) || err.retryable;
            // The user already tapped Post and the signal is the problem: don't make them
            // tap again — it goes to the outbox and posts once they're back online.
            if (retryable && ref.current?.submitRequested) {
              queueOffline('post');
              return;
            }
            set((x) =>
              x.run === run
                ? {
                    ...x,
                    phase: 'failed',
                    uploadRetryable: retryable,
                    uploadLimited: err instanceof UploadFailed && err.limited,
                    uploadError: !isOnline()
                      ? 'No connection.'
                      : err instanceof Error
                        ? err.message
                        : 'Upload failed.',
                  }
                : x,
            );
          }
        }
      })();
    },
    [set, doSubmit, queueOffline],
  );

  /** Before another post (or account) takes over: what's in the composer isn't lost. */
  const settle = useCallback(() => {
    const c = ref.current;
    let handed = false;
    if (c && !c.postedId && c.phase !== 'rejected') {
      if (c.submitRequested) {
        // Post was pressed. If it's being posted this second, that carries on by itself.
        if (postingRun.current !== c.run) toOutbox(c, 'post');
        handed = true;
      } else if (isBusiness && c.ownerId === user?.id) {
        toOutbox(c, 'draft');
        handed = true;
      } else if (c.ownerId) {
        void keepPostOnPhone(c.ownerId, c, { replace: false }).catch(() => {});
      }
    }
    abortRef.current?.(handed);
    abortRef.current = null;
    ref.current = null;
    setComposition(null);
  }, [toOutbox, isBusiness, user?.id]);

  // Switching account: hand it over while still signed in to the account it belongs to.
  useEffect(() => registerSwitchFlusher(async () => settle()), [settle]);
  // Signed out, or any other change of account: never left showing under another one.
  useEffect(() => {
    const c = ref.current;
    if (c?.ownerId && c.ownerId !== user?.id) {
      abortRef.current?.();
      abortRef.current = null;
      ref.current = null;
       
      setComposition(null);
    }
  }, [user?.id]);

  const begin = useCallback(
    (
      media: PickedMedia,
      defaults: { visibility: 'public' | 'private' | 'groups' },
      extras: PickedMedia[] = [],
      overlays: VideoOverlay[] = [],
      restore?: { id: string; draft: Draft },
    ) => {
      settle();
      const postId = Crypto.randomUUID();
      // A video on its own is sent straight to storage and prepared in the background.
      const background = media.type === 'video' && extras.length === 0 && Platform.OS !== 'web';
      const comp: Composition = {
        id: restore?.id ?? nextId(),
        run: ++runCounter,
        postId,
        ownerId: user?.id ?? null,
        restored: !!restore,
        media: { ...media, jobId: background ? postId : undefined },
        extras: extras.slice(0, 4), // cover + up to 4 extras = 5 items max
        overlays: overlays.slice(0, 20),
        progress: 0,
        phase: 'uploading',
        result: null,
        extraResults: [],
        uploaded: [],
        rejection: null,
        uploadError: null,
        uploadRetryable: false,
        uploadLimited: false,
        draft: restore?.draft ?? {
          caption: '',
          altText: '',
          visibility: defaults.visibility,
          groupIds: [],
          attachLocation: false,
          locationCell: null,
          locationLabel: null,
          placeRef: null,
          tags: [],
          partnerBrand: null,
          // "Be the first" from the Local map starts the post at that place.
          ...takePendingPlace(),
        },
        submitRequested: false,
        posting: false,
        postedId: null,
        postError: null,
      };
      ref.current = comp;
      setComposition(comp);
      runPipeline(comp.id);
    },
    [runPipeline, settle, user?.id],
  );

  const updateDraft = useCallback(
    (patch: Partial<Draft>) => {
      set((x) => ({ ...x, draft: { ...x.draft, ...patch } }));
    },
    [set],
  );

  const retryUpload = useCallback(() => {
    const c = ref.current;
    if (!c) return;
    set((x) => ({ ...x, phase: 'uploading', progress: 0, uploadError: null, uploadRetryable: false, extraResults: [] }));
    runPipeline(c.id);
  }, [set, runPipeline]);

  const submit = useCallback(() => {
    const c = ref.current;
    if (!c || c.phase === 'rejected' || c.posting || c.postedId) return;
    // Still going up or being prepared: the outbox sees it through, even if the app closes.
    if (c.phase === 'uploading' && c.media.jobId) {
      queueOffline('post');
      void dismissCameraCoach();
      return;
    }
    set((x) => ({ ...x, submitRequested: true }));
    if (c.phase === 'ready') void doSubmit();
    // else: doSubmit runs automatically when the pipeline resolves.
  }, [set, doSubmit, queueOffline]);

  const clear = useCallback((run?: number) => {
    if (run !== undefined && ref.current?.run !== run) return;
    abortRef.current?.();
    abortRef.current = null;
    ref.current = null;
    setComposition(null);
  }, []);

  const value = useMemo<UploadContextValue>(
    () => ({ composition, begin, updateDraft, retryUpload, submit, clear, queueOffline }),
    [composition, begin, updateDraft, retryUpload, submit, clear, queueOffline],
  );

  return <UploadContext.Provider value={value}>{children}</UploadContext.Provider>;
}

export function useUpload(): UploadContextValue {
  const ctx = useContext(UploadContext);
  if (!ctx) throw new Error('useUpload must be used within an UploadManagerProvider');
  return ctx;
}

/** The request didn't get through, whatever the phone says about its connection. */
function isConnectionError(e: unknown): boolean {
  if (e instanceof UploadFailed) return e.retryable;
  const m = String((e as { message?: unknown })?.message ?? '');
  return /network|timed? ?out|failed to fetch|fetch failed|abort/i.test(m);
}

// Non-accusatory, does not reveal thresholds or how to evade them.
function rejectionMessage(_reason: string): string {
  return "This media can't be posted because it doesn't meet our content guidelines.";
}
