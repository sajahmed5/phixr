import { supabase } from '@/lib/supabase';

/**
 * Parent approval for a teen going public, where their country asks for it
 * (20261202120000_parent_approval, 20261202130000_country_teen_rules).
 * A parent approves through their own Phixr account, or by the email link that the
 * parent-approval Edge Function sends; the parent's web page is app/parent.tsx.
 */

export const RELATIONS = [
  { value: 'mother', label: 'Mother' },
  { value: 'father', label: 'Father' },
  { value: 'parent', label: 'Parent' },
  { value: 'step_parent', label: 'Step-parent' },
  { value: 'guardian', label: 'Guardian' },
  { value: 'grandparent', label: 'Grandparent' },
  { value: 'carer', label: 'Carer' },
] as const;
export type Relation = (typeof RELATIONS)[number]['value'];

export const relationLabel = (r: string | null) => RELATIONS.find((x) => x.value === r)?.label ?? null;

export type MyParentApproval = {
  under_16: boolean;
  status: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'cancelled' | null;
  route: 'account' | 'email' | null;
  parent_handle: string | null;
  parent_name: string | null;
  parent_relation: string | null;
  created_at: string | null;
  decided_at: string | null;
};

/** The database's own words after "parent_approval: ", if it refused. */
export function approvalError(e: unknown, fallback: string): string {
  const msg = (e as { message?: string } | null)?.message ?? '';
  const m = /parent_approval: (.+)$/.exec(msg);
  if (!m) return fallback;
  const why = m[1];
  return why.charAt(0).toUpperCase() + why.slice(1) + (why.endsWith('.') ? '' : '.');
}

export async function getMyParentApproval(): Promise<MyParentApproval | null> {
  const { data, error } = await supabase.rpc('my_parent_approval');
  if (error) throw error;
  return ((data as MyParentApproval[] | null) ?? [])[0] ?? null;
}

export type ApprovalPurpose = 'public' | 'join';

/** Ask a parent who has a Phixr account: to go public, or (a waiting account) to join. */
export async function askParentAccount(handle: string, purpose: ApprovalPurpose = 'public'): Promise<void> {
  const { error } = await supabase.rpc('request_parent_approval', { _parent_handle: handle, _purpose: purpose });
  if (error) throw error;
}

/** Ask a parent by email. The link goes only to their inbox. */
export async function askParentEmail(email: string, purpose: ApprovalPurpose = 'public'): Promise<void> {
  const { data, error } = await supabase.functions.invoke('parent-approval', {
    body: { action: 'request', email, purpose },
  });
  if (error) {
    // The function's own words are in the response body.
    const ctx = (error as { context?: Response }).context;
    const body = ctx ? await ctx.json().catch(() => null) : null;
    const why = (body as { error?: string } | null)?.error ?? 'Couldn’t send the email.';
    throw new Error(why.charAt(0).toUpperCase() + why.slice(1));
  }
  if ((data as { error?: string } | null)?.error) throw new Error((data as { error: string }).error);
}

export async function cancelParentRequest(): Promise<void> {
  const { error } = await supabase.rpc('cancel_parent_approval');
  if (error) throw error;
}

// ---- The parent's side, in the app ----

export type ParentRequest = {
  id: string;
  status: string;
  child_handle: string;
  child_name: string;
  child_avatar_url: string | null;
  expired: boolean;
  purpose: ApprovalPurpose;
};

export async function getParentRequest(id: string): Promise<ParentRequest | null> {
  const { data, error } = await supabase.rpc('get_parent_request', { _id: id });
  if (error) throw error;
  return ((data as ParentRequest[] | null) ?? [])[0] ?? null;
}

export async function respondParentRequest(
  id: string,
  approve: boolean,
  relation: Relation | null,
  confirmed: boolean,
): Promise<'approved' | 'declined' | 'closed'> {
  const { data, error } = await supabase.rpc('respond_parent_request', {
    _id: id,
    _approve: approve,
    _relation: relation,
    _confirmed: confirmed,
  });
  if (error) throw error;
  return data as 'approved' | 'declined' | 'closed';
}

export type TeenApproval = {
  id: string;
  child_handle: string;
  child_name: string;
  child_avatar_url: string | null;
  decided_at: string;
  purpose: ApprovalPurpose;
  /** 'withdrawn' here means a joined account the parent paused. */
  status: 'approved' | 'withdrawn';
};

export async function getMyTeenApprovals(): Promise<TeenApproval[]> {
  const { data, error } = await supabase.rpc('my_teen_approvals');
  if (error) throw error;
  return (data as TeenApproval[] | null) ?? [];
}

export async function withdrawTeenApproval(id: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('withdraw_parent_approval', { _id: id });
  if (error) throw error;
  return data === true;
}

// ---- The parent's web page (no account) ----

export type EmailLinkView = {
  status: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'cancelled';
  expired: boolean;
  child_handle: string;
  child_name: string;
  child_avatar_url: string | null;
  purpose: ApprovalPurpose;
};

async function callLink<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('parent-approval', { body });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const b = ctx ? await ctx.json().catch(() => null) : null;
    throw new Error((b as { error?: string } | null)?.error ?? 'Something went wrong. Try again.');
  }
  return data as T;
}

export const viewEmailLink = (token: string) => callLink<EmailLinkView>({ action: 'view', token });

export const decideEmailLink = (
  token: string,
  d: { approve: boolean; name: string; relation: Relation | null; email: string; dob: string | null; confirmed: boolean },
) => callLink<{ result: 'approved' | 'declined' | 'closed' }>({ action: 'decide', token, ...d });

export const withdrawEmailLink = (token: string) => callLink<{ ok: boolean }>({ action: 'withdraw', token });

export const deleteChildByLink = (token: string) => callLink<{ ok: boolean }>({ action: 'delete', token });

/** A parent signed in to Phixr deletes the child account they were asked to agree to. */
export const deleteChildAccount = (approvalId: string) =>
  callLink<{ ok: boolean }>({ action: 'delete', approval_id: approvalId });

// ---- The waiting screen ----

export type JoinStatus = {
  waiting: boolean;
  paused?: boolean;
  account_only?: boolean;
  delete_after?: string;
  status?: 'pending' | 'approved' | 'declined' | 'withdrawn' | 'cancelled' | null;
  route?: 'account' | 'email' | null;
  parent_handle?: string | null;
  asked_at?: string | null;
};

export async function getMyJoinStatus(): Promise<JoinStatus> {
  const { data, error } = await supabase.rpc('my_join_status');
  if (error) throw error;
  return (data ?? { waiting: false }) as JoinStatus;
}
