import { supabase } from '@/lib/supabase';

/**
 * The company's application to be approved on Phixr (docs/business-verification-plan.md).
 * The company is approved separately from its places. Nothing public changes until a
 * moderator approves it; the server decides what can be edited and sent, and when.
 */

export type ApplicationStatus =
  | 'draft'
  | 'submitted'
  | 'more_info'
  | 'approved'
  | 'rejected'
  | 'withdrawn';

export type Works = 'office' | 'customers_visit' | 'goes_to_customers' | 'online';

export type BusinessApplication = {
  status: ApplicationStatus;
  trading_name: string;
  registered_name: string;
  business_type: string;
  /** What they do, in their words. Only the team sees it. */
  about?: string;
  website: string;
  /** Where it's registered. Absent from a server that doesn't ask yet: the UK. */
  country?: string;
  us_state?: string | null;
  company_number: string;
  works: Works[];
  areas: string[];
  decision_reason: string | null;
  submitted_at: string | null;
  decided_at: string | null;
};

export type ApplicationFields = Pick<
  BusinessApplication,
  'trading_name' | 'registered_name' | 'business_type' | 'about' | 'website' | 'country' | 'us_state' | 'company_number' | 'works' | 'areas'
>;

export const MAX_ABOUT = 300;

export type ApplicationMessage = {
  id: number;
  at: string;
  from: 'business' | 'phixr';
  message: string;
};

export const MAX_AREAS = 30;
export const MAX_AREA_LENGTH = 60;

export const WORKS_OPTIONS: { key: Works; label: string; hint: string }[] = [
  { key: 'office', label: 'We have an office', hint: 'Staff work there. Customers don’t usually visit.' },
  { key: 'customers_visit', label: 'Customers visit us', hint: 'A shop, restaurant, salon or similar.' },
  { key: 'goes_to_customers', label: 'We go to customers', hint: 'Care, trades, deliveries or events.' },
  { key: 'online', label: 'We work online', hint: 'You sell to or serve customers online.' },
];

/** The one-line status used on the settings card and at the top of the application. */
export const STATUS_TITLE: Record<ApplicationStatus, string> = {
  draft: 'Not sent yet',
  submitted: 'Being checked',
  more_info: 'We need a bit more',
  approved: 'Approved',
  rejected: 'Not approved',
  withdrawn: 'Approval ended',
};

/** Can the business change its details now? (The server decides; this mirrors it.) */
export const isEditable = (s: ApplicationStatus) => s !== 'submitted' && s !== 'approved';

export async function getMyApplication(): Promise<BusinessApplication | null> {
  const { data, error } = await supabase.rpc('get_my_business_application');
  if (error) throw error;
  return (data ?? null) as BusinessApplication | null;
}

export async function saveApplication(fields: Partial<ApplicationFields>): Promise<BusinessApplication> {
  const { data, error } = await supabase.rpc('save_business_application', { _fields: fields });
  if (error) throw error;
  return data as BusinessApplication;
}

export async function submitApplication(): Promise<BusinessApplication> {
  const { data, error } = await supabase.rpc('submit_business_application');
  if (error) throw error;
  return data as BusinessApplication;
}

/** Approved companies: how they work, areas and website. Names need a fresh check. */
export async function updateApproved(
  fields: Pick<ApplicationFields, 'works' | 'areas' | 'website'>,
): Promise<BusinessApplication> {
  const { data, error } = await supabase.rpc('update_approved_business', { _fields: fields });
  if (error) throw error;
  return data as BusinessApplication;
}

export async function getApplicationMessages(): Promise<ApplicationMessage[]> {
  const { data, error } = await supabase.rpc('get_my_business_application_messages');
  if (error) throw error;
  return (data ?? []) as ApplicationMessage[];
}

export async function sendApplicationMessage(message: string): Promise<void> {
  const { error } = await supabase.rpc('send_business_application_message', { _message: message });
  if (error) throw error;
}

/** Server refusals, in words for the person applying. */
export function applicationError(e: unknown): string {
  const raw = e && typeof e === 'object' && 'message' in e ? String(e.message) : '';
  if (raw.includes('confirm_email')) return 'Confirm your email first. The link is in your inbox.';
  if (raw.includes('not a business account')) return 'This is for business accounts. Switch in Settings → Business account.';
  if (raw.includes('can\'t be changed')) return 'Your application has already been sent, so it can’t be changed right now.';
  if (raw.includes('area too long')) return `Keep each area under ${MAX_AREA_LENGTH} letters.`;
  if (raw.includes('missing trading_name')) return 'Add the name people know you by.';
  if (raw.includes('missing registered_name')) return 'Add your registered name.';
  if (raw.includes('missing business_type')) return 'Say what kind of business you are.';
  if (raw.includes('missing state') || raw.includes('unknown state')) return 'Choose the state it’s registered in.';
  if (raw.includes('unknown country')) return 'Choose the country it’s registered in.';
  if (raw.includes('missing works')) return 'Choose how you work.';
  if (raw.includes('missing areas')) return 'Add at least one area you cover.';
  if (raw.includes('missing video')) return 'Record a new live video first. One from before a decision doesn’t count.';
  if (raw.includes('nothing to submit')) return 'This application has already been sent.';
  if (raw.includes('too many messages')) return 'You’ve sent several messages today. Try again tomorrow.';
  if (raw.includes('about')) return `Keep what you do under ${MAX_ABOUT} letters.`;
  if (raw.includes('company_number')) return 'Check the company number.';
  return 'Something went wrong. Check your connection and try again.';
}

/** Companies House style: letters and numbers only, spaces ignored. Blank is fine. */
export function cleanCompanyNumber(raw: string): string {
  return raw.replace(/\s/g, '').toUpperCase();
}
export const companyNumberOk = (raw: string, country = 'GB') => {
  const n = cleanCompanyNumber(raw);
  if (n === '') return true;
  return country === 'GB' ? /^[A-Z0-9]{6,10}$/.test(n) : /^[A-Z0-9][A-Z0-9./-]{1,29}$/.test(n);
};

/** Blank is fine; otherwise it must look like a web address. */
export const websiteOk = (raw: string) => {
  const s = raw.trim();
  return s === '' || /^(https?:\/\/)?[^\s/@]+\.[^\s/@.]{2,}(\/\S*)?$/i.test(s);
};
