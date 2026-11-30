// ============================================================================
// vision.ts — PIPELINE STEP 4 (ADULT CONTENT SCAN) + VISION TAGGING.
//
// A SINGLE Google Cloud Vision `images:annotate` call returns BOTH the
// SafeSearch verdict (adult scan) and label suggestions, so we pay once.
// Thresholds are configuration (config.ts), never magic numbers here.
//
// FAIL-SAFE: if no vision provider is configured, we do NOT auto-approve —
// the caller flags the post for human review instead (see index.ts).
// ============================================================================
import { config } from './config.ts';

// Google SafeSearch likelihood → numeric 0..5.
const LIKELIHOOD: Record<string, number> = {
  UNKNOWN: 0, VERY_UNLIKELY: 1, UNLIKELY: 2, POSSIBLE: 3, LIKELY: 4, VERY_LIKELY: 5,
};

export type LabelSuggestion = { name: string; confidence: number };

export type VisionResult = {
  provider: 'google' | 'none';
  decision: 'reject' | 'flag' | 'approve';
  reason: string | null; // populated when decision === 'reject'
  scores: { adult: number; racy: number; violence: number } | null;
  labels: LabelSuggestion[];
  /** Named places recognised from the pixels (e.g. "teotihuacan"), best first. */
  landmarks: LabelSuggestion[];
};

export function decide(
  scores: { adult: number; racy: number; violence: number },
  hasPerson: boolean,
): { decision: 'reject' | 'flag' | 'approve'; reason: string | null } {
  const m = config.moderation;
  if (scores.adult >= m.adultRejectAt) return { decision: 'reject', reason: 'Adult content above the allowed threshold.' };
  if (scores.violence >= m.violenceRejectAt) return { decision: 'reject', reason: 'Graphic/violent content above the allowed threshold.' };
  if (scores.adult >= m.adultFlagAt) return { decision: 'flag', reason: null };
  // "Racy" alone misfires on animals and scenery (a white dog by a lake scored
  // VERY_LIKELY). It only holds a post when Vision also sees a person —
  // decided with Saj 2026-11-27. The adult (nudity) score is unaffected.
  if (scores.racy >= m.racyFlagAt && hasPerson) return { decision: 'flag', reason: null };
  return { decision: 'approve', reason: null };
}

/** Does Vision see a person or human body part? (raw labels, before filtering) */
export function seesPerson(raw: { description?: string; score?: number }[]): boolean {
  const m = config.moderation;
  return raw.some((l) => {
    const name = (l.description ?? '').trim().toLowerCase();
    if ((l.score ?? 0) < m.personLabelMinConfidence || !name) return false;
    return m.personLabels.has(name) || name.includes('human');
  });
}

function normaliseLabels(raw: { description?: string; score?: number }[]): LabelSuggestion[] {
  const seen = new Set<string>();
  const out: LabelSuggestion[] = [];
  for (const l of raw) {
    const name = (l.description ?? '').trim().toLowerCase();
    const confidence = l.score ?? 0;
    if (!name) continue;
    if (confidence < config.tagging.labelMinConfidence) continue; // filter low confidence
    if (config.tagging.genericLabelDenylist.has(name)) continue; // filter uselessly generic
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ name, confidence });
  }
  return out;
}

function normaliseLandmarks(raw: { description?: string; score?: number }[]): LabelSuggestion[] {
  const t = config.tagging;
  const seen = new Set<string>();
  const out: LabelSuggestion[] = [];
  for (const l of raw) {
    const name = (l.description ?? '').trim().toLowerCase();
    const confidence = l.score ?? 0;
    if (!name || confidence < t.landmarkMinConfidence || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, confidence });
    if (out.length >= t.landmarkMaxResults) break;
  }
  return out;
}

/** Scan the (already stripped) display image and gather label suggestions. */
export async function scanAndLabel(
  displayJpeg: Uint8Array,
  opts: { landmarks?: boolean } = {},
): Promise<VisionResult> {
  if (config.visionProvider === 'none' || !config.googleVisionApiKey) {
    // No provider → cannot certify safety → caller must flag for review.
    return { provider: 'none', decision: 'flag', reason: null, scores: null, labels: [], landmarks: [] };
  }

  const b64 = base64Encode(displayJpeg);
  const url = `https://vision.googleapis.com/v1/images:annotate?key=${config.googleVisionApiKey}`;
  const body = {
    requests: [{
      image: { content: b64 },
      features: [
        { type: 'SAFE_SEARCH_DETECTION' },
        { type: 'LABEL_DETECTION', maxResults: 25 },
        ...(config.tagging.landmarksEnabled && opts.landmarks !== false
          ? [{ type: 'LANDMARK_DETECTION', maxResults: config.tagging.landmarkMaxResults }]
          : []),
      ],
    }],
  };

  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) {
    // A failed scan must not silently approve. Surface as flag so a human reviews.
    return { provider: 'google', decision: 'flag', reason: null, scores: null, labels: [], landmarks: [] };
  }
  const json = await res.json();
  const r = json?.responses?.[0] ?? {};
  const ss = r.safeSearchAnnotation;
  if (!ss) {
    // Vision can answer 200 with an error for this one picture. Not checked, so not approved.
    console.error('[media-pipeline] vision gave no verdict:', r.error?.message ?? 'no reason');
    return { provider: 'google', decision: 'flag', reason: null, scores: null, labels: [], landmarks: [] };
  }
  const scores = {
    adult: LIKELIHOOD[ss.adult] ?? 0,
    racy: LIKELIHOOD[ss.racy] ?? 0,
    violence: LIKELIHOOD[ss.violence] ?? 0,
  };
  const hasPerson = seesPerson(r.labelAnnotations ?? []);
  const { decision, reason } = decide(scores, hasPerson);
  // Server log only (never returned to the client, so thresholds can't be
  // probed): lets moderators see WHY something was held or refused.
  if (decision !== 'approve' || scores.racy >= config.moderation.racyFlagAt) {
    console.log(`[media-pipeline] safesearch ${decision}: adult=${scores.adult} racy=${scores.racy} violence=${scores.violence} medical=${LIKELIHOOD[ss.medical] ?? 0} spoof=${LIKELIHOOD[ss.spoof] ?? 0} person=${hasPerson}`);
  }
  const labels = normaliseLabels(r.labelAnnotations ?? []);
  const landmarks = normaliseLandmarks(r.landmarkAnnotations ?? []);
  return { provider: 'google', decision, reason, scores, labels, landmarks };
}

/** Vision takes at most 16 pictures in one request. */
const BATCH = 16;

export type FrameVerdict = { decision: 'reject' | 'flag' | 'approve'; reason: string | null };

/**
 * A whole video's safety check, from pictures taken all through it. One bad picture alone
 * holds the post for a person to look at (a single odd frame can be a mistake); two or more
 * refuse it. Anything that couldn't be checked is held, never approved.
 */
export function decideFrames(each: FrameVerdict[]): FrameVerdict {
  const rejected = each.filter((f) => f.decision === 'reject');
  if (rejected.length >= 2) return rejected[0];
  if (rejected.length === 1 || each.some((f) => f.decision === 'flag')) return { decision: 'flag', reason: null };
  return each.length > 0 ? { decision: 'approve', reason: null } : { decision: 'flag', reason: null };
}

export async function scanFrames(frames: string[]): Promise<FrameVerdict> {
  if (frames.length === 0 || config.visionProvider === 'none' || !config.googleVisionApiKey) {
    return { decision: 'flag', reason: null };
  }
  const url = `https://vision.googleapis.com/v1/images:annotate?key=${config.googleVisionApiKey}`;
  const batches: string[][] = [];
  for (let i = 0; i < frames.length; i += BATCH) batches.push(frames.slice(i, i + BATCH));
  const each = (await Promise.all(batches.map(async (batch): Promise<FrameVerdict[]> => {
    const unchecked = batch.map(() => ({ decision: 'flag' as const, reason: null }));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requests: batch.map((content) => ({
            image: { content },
            features: [{ type: 'SAFE_SEARCH_DETECTION' }, { type: 'LABEL_DETECTION', maxResults: 15 }],
          })),
        }),
      });
      if (!res.ok) return unchecked;
      const responses = ((await res.json())?.responses ?? []) as Record<string, never>[];
      return batch.map((_, i) => {
        const r = responses[i] as unknown as {
          safeSearchAnnotation?: Record<string, string>;
          labelAnnotations?: { description?: string; score?: number }[];
        } | undefined;
        const ss = r?.safeSearchAnnotation;
        if (!ss) return { decision: 'flag' as const, reason: null };
        return decide(
          { adult: LIKELIHOOD[ss.adult] ?? 0, racy: LIKELIHOOD[ss.racy] ?? 0, violence: LIKELIHOOD[ss.violence] ?? 0 },
          seesPerson(r?.labelAnnotations ?? []),
        );
      });
    } catch {
      return unchecked;
    }
  }))).flat();
  const verdict = decideFrames(each);
  if (verdict.decision !== 'approve') {
    const n = (d: string) => each.filter((f) => f.decision === d).length;
    console.log(`[media-pipeline] video frames ${verdict.decision}: ${n('reject')} reject, ${n('flag')} flag of ${each.length}`);
  }
  return verdict;
}

function base64Encode(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
