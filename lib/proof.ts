import { AESEncryptionKey, aesEncryptAsync } from 'expo-crypto';
import { File } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';

import { supabase } from '@/lib/supabase';
import { compressVideo } from '@/lib/video-compress';

/**
 * Proof for a company, a place or a person: photos of documents, and videos recorded here
 * and now with numbers the server has just made up. Private: nobody but the Phixr team can
 * see it, and it's deleted after the decision (docs/business-verification-plan.md). Each file
 * is encrypted here with its own key from the server before it's sent.
 */

export type ProofSubject = 'company' | 'claim' | 'place' | 'person';

export type Proof = {
  id: string;
  kind: 'document' | 'video';
  doc_type: string | null;
  created_at: string;
};

export type Started = { id: string; path: string; numbers: string | null; key: string | null };
type Coords = { lat: number; lon: number } | null;

export const MAX_PROOF_FILES = 6;
// A place's walkthrough goes outside and then through staff-only areas: up to 3 minutes.
export const VIDEO_SECONDS: Record<ProofSubject, number> = { company: 120, claim: 180, place: 180, person: 60 };

export async function getProofs(subject: ProofSubject, subjectId: string | null): Promise<Proof[]> {
  const { data, error } = await supabase.rpc('get_my_proofs', { _subject: subject, _subject_id: subjectId });
  if (error) throw error;
  return (data ?? []) as Proof[];
}

async function begin(
  subject: ProofSubject,
  subjectId: string | null,
  kind: Proof['kind'],
  docType: string | null,
  at: Coords,
): Promise<Started> {
  const { data, error } = await supabase.rpc('begin_proof', {
    _subject: subject,
    _subject_id: subjectId,
    _kind: kind,
    _doc_type: docType,
    _lat: at?.lat ?? null,
    _lon: at?.lon ?? null,
    _encrypt: true,
  });
  if (error) throw error;
  const started = data as Started;
  if (!started.key) throw new Error('proof: no key');
  return started;
}

/** The numbers to say, made by the server now. Recording must start straight away. */
export const beginVideo = (subject: ProofSubject, subjectId: string | null, at: Coords) =>
  begin(subject, subjectId, 'video', null, at);

/**
 * Clip 2 of a business video, on the back camera. Asked for straight after clip 1 (the
 * numbers, to the selfie camera) is recorded: the server allows only seconds between them.
 */
export async function continueVideo(first: Started, at: Coords): Promise<Started> {
  const { data, error } = await supabase.rpc('continue_proof', {
    _first: first.id,
    _lat: at?.lat ?? null,
    _lon: at?.lon ?? null,
  });
  if (error) throw error;
  const started = data as Started;
  if (!started.key) throw new Error('proof: no key');
  return started;
}

/** Straight after recording stops: the server allows only a few minutes. */
export async function videoRecorded(id: string, at: Coords): Promise<void> {
  const { error } = await supabase.rpc('recorded_proof', { _id: id, _lat: at?.lat ?? null, _lon: at?.lon ?? null });
  if (error) throw error;
}

async function upload(started: Started, uri: string, contentType: string): Promise<void> {
  const bytes = await new File(uri).arrayBuffer();
  if (bytes.byteLength === 0) throw new Error('proof: empty file');
  const key = await AESEncryptionKey.import(started.key!, 'hex');
  const sealed = await (await aesEncryptAsync(new Uint8Array(bytes), key)).combined('bytes');
  // An exact copy: the upload wants a plain buffer with nothing around it.
  const body = new Uint8Array(sealed).buffer;
  const { error } = await supabase.storage.from('proof').upload(started.path, body, { contentType, upsert: false });
  // Already there: an earlier try arrived but its answer was lost. Just finish it.
  const arrived = !!error && /exists|duplicate/i.test(error.message);
  if (error && !arrived) throw error;
  const { error: doneErr } = await supabase.rpc('finish_proof', { _id: started.id });
  if (doneErr) throw doneErr;
}

/** 720p is plenty to check by, and makes one kind of file every reviewer can play. */
export async function prepareVideo(uri: string, onProgress?: (fraction: number) => void): Promise<string> {
  const mp4 = await compressVideo(uri, { maxSize: 1280, bitrate: 2_000_000 }, onProgress);
  return mp4.startsWith('file://') ? mp4 : `file://${mp4}`;
}

export const uploadVideo = (started: Started, mp4Uri: string) => upload(started, mp4Uri, 'video/mp4');

export async function addDocument(
  subject: ProofSubject,
  subjectId: string | null,
  docType: string,
  uri: string,
): Promise<void> {
  // Re-saving drops the photo's location and other hidden details.
  const ctx = ImageManipulator.ImageManipulator.manipulate(uri);
  ctx.resize({ width: 1800 });
  const image = await ctx.renderAsync();
  const out = await image.saveAsync({ compress: 0.8, format: ImageManipulator.SaveFormat.JPEG });
  const started = await begin(subject, subjectId, 'document', docType, null);
  await upload(started, out.uri, 'image/jpeg');
}

export async function removeProof(id: string): Promise<void> {
  const { error } = await supabase.rpc('remove_proof', { _id: id });
  if (error) throw error;
}

export function proofError(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String(e.message) : '';
  if (raw.includes('too many files')) return `You can add up to ${MAX_PROOF_FILES}. Remove one first.`;
  if (raw.includes('too many tries')) return 'You’ve added a lot today. Try again tomorrow.';
  if (raw.includes('took too long')) return 'That took too long after the numbers appeared. Record it again.';
  if (/row-level security|unauthorized/i.test(raw)) return 'It’s been too long since you recorded. Record it again.';
  if (raw.includes('not open')) return 'You can’t add proof to this right now.';
  if (raw.includes('not available')) return 'This is for adults with an active account.';
  return 'Couldn’t send that. Check your connection and try again.';
}
