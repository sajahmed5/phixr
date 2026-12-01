import { useEffect, useState } from 'react';

import { cleanCompanyNumber, companyNumberOk } from '@/lib/business-application';
import { supabase } from '@/lib/supabase';

/** What Companies House says about a company number. */
export type CompanyLookup =
  | { status: 'found'; number: string; name: string; company_status: string; closed_on: string | null; address: string }
  | { status: 'not_found'; number: string }
  | { status: 'unavailable' };

const CLOSED = ['dissolved', 'converted-closed', 'removed', 'closed'];
export const isClosed = (c: CompanyLookup) => c.status === 'found' && CLOSED.includes(c.company_status);

/** "voluntary-arrangement" → "Voluntary arrangement". */
export const companyStatusLabel = (s: string) => {
  const t = s.replace(/-/g, ' ');
  return t ? t[0].toUpperCase() + t.slice(1) : 'Status not given';
};

const day = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Why a number can't be used, or null if it can. A number we couldn't check is let through. */
export function companyProblem(c: CompanyLookup): string | null {
  if (c.status === 'not_found') return 'No company has that number. Check it, or leave it blank.';
  if (c.status === 'found' && isClosed(c)) {
    return `Companies House says ${c.name} closed${c.closed_on ? ` on ${day(c.closed_on)}` : ''}. Check the number.`;
  }
  return null;
}

/** Same name, however it's punctuated: "H.G. Care Ltd" and "HG CARE LIMITED". */
export const sameCompanyName = (a: string, b: string) => {
  const key = (s: string) =>
    s
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/\blimited\b/g, 'ltd')
      .replace(/[^a-z0-9]/g, '');
  return key(a) === key(b);
};

// One number is asked once per session: coming back to the form doesn't use up the limit.
const asked = new Map<string, CompanyLookup>();

export async function lookUpCompany(raw: string): Promise<CompanyLookup> {
  const number = cleanCompanyNumber(raw);
  const known = asked.get(number);
  if (known) return known;
  const { data, error } = await supabase.functions.invoke('company-lookup', { body: { number } });
  if (error) {
    let code = '';
    try {
      const ctx = (error as { context?: Response }).context;
      code = ctx ? String(((await ctx.json()) as { error?: string }).error ?? '') : '';
    } catch {
      // not JSON: offline, or the function isn't there
    }
    return code === 'bad_number' ? { status: 'not_found', number } : { status: 'unavailable' };
  }
  const answer = data as CompanyLookup;
  if (answer.status !== 'unavailable') asked.set(number, answer);
  return answer;
}

/** Looks a typed company number up once it stops changing. */
export function useCompanyLookup(raw: string): { checking: boolean; answer: CompanyLookup | null } {
  const number = cleanCompanyNumber(raw);
  const ready = number.length >= 6 && companyNumberOk(number);
  const [got, setGot] = useState<{ number: string; answer: CompanyLookup } | null>(null);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const t = setTimeout(() => {
      // A lookup that hangs mustn't hold up the form.
      const late = new Promise<CompanyLookup>((r) => setTimeout(() => r({ status: 'unavailable' }), 9000));
      Promise.race([lookUpCompany(number), late])
        .catch((): CompanyLookup => ({ status: 'unavailable' }))
        .then((answer) => alive && setGot({ number, answer }));
    }, 800);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [number, ready]);
  const answer = ready && got?.number === number ? got.answer : null;
  return { checking: ready && !answer, answer };
}
