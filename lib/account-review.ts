import { supabase } from '@/lib/supabase';

/**
 * People asking for a tick (well-known, 18+, decided by hand), and name changes on
 * accounts that already have one. docs/business-verification-plan.md.
 */

export type TickStatus = 'draft' | 'submitted' | 'more_info' | 'approved' | 'rejected' | 'withdrawn';
export type TickRequest = {
  status: TickStatus;
  known_as: string;
  why: string;
  links: string[];
  decision_reason: string | null;
  submitted_at: string | null;
};

export async function getTickRequest(): Promise<TickRequest | null> {
  const { data, error } = await supabase.rpc('get_my_tick_request');
  if (error) throw error;
  return (data ?? null) as TickRequest | null;
}

export async function saveTickRequest(f: Pick<TickRequest, 'known_as' | 'why' | 'links'>): Promise<TickRequest> {
  const { data, error } = await supabase.rpc('save_tick_request', { _fields: f });
  if (error) throw error;
  return data as TickRequest;
}

export async function submitTickRequest(): Promise<TickRequest> {
  const { data, error } = await supabase.rpc('submit_tick_request');
  if (error) throw error;
  return data as TickRequest;
}

export type NameReview = {
  id: string;
  field: 'name' | 'handle';
  old_value: string;
  new_value: string;
  status: 'asked' | 'answered';
  message: string | null;
  respond_by: string | null;
  response: string | null;
};

export async function getNameReview(): Promise<NameReview | null> {
  const { data, error } = await supabase.rpc('get_my_name_review');
  if (error) throw error;
  return (data ?? null) as NameReview | null;
}

export async function answerNameReview(id: string, text: string): Promise<void> {
  const { error } = await supabase.rpc('respond_name_review', { _id: id, _text: text });
  if (error) throw error;
}

/** "instagram.com/me" → a full link, or null if it doesn't look like one. */
export function asLink(raw: string): string | null {
  const s = raw.trim();
  const full = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return /^https?:\/\/[^\s/@]+\.[^\s]+$/i.test(full) && full.length <= 200 ? full : null;
}

export function tickError(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String(e.message) : '';
  if (raw.includes('confirm_email')) return 'Confirm your email first.';
  if (raw.includes('18 and over')) return 'Ticks for people are for over-18s.';
  if (raw.includes('bad link')) return 'Check the links. Each should be a full web address.';
  if (raw.includes('missing known_as')) return 'Add the name you’re known by.';
  if (raw.includes('missing why')) return 'Tell us what you’re known for.';
  if (raw.includes('missing links')) return 'Add at least one link.';
  if (raw.includes('missing video')) return 'Record your video first.';
  if (raw.includes('can\'t be changed')) return 'Your request has already been sent.';
  if (raw.includes('nothing to submit')) return 'Your request has already been sent.';
  if (raw.includes('already answered')) return 'You’ve already answered this.';
  return 'Something went wrong. Check your connection and try again.';
}
