# Phixr pre-launch work plan

You are working on the Phixr repo (Expo app + Supabase backend). An independent review found the app in good shape, with a few gaps to close before launch. Work through the phases below **in order**.

## How to work

- Do **one phase at a time**, each on its own branch with its own pull request.
- At the start of each phase, briefly tell me what you're about to change. Then do it.
- At the end of each phase, run `npm run typecheck` and `npm run lint` (and the tests, once Phase 1 exists) and show me they pass. Then **stop and wait for me to say "next"** before starting the next phase.
- Explain what you did in plain English. I'm not a professional developer.
- Never run anything against the production Supabase project. Use a local Supabase (`supabase start`) or a Supabase branch.
- Every new migration needs a matching rollback script in `supabase/rollback/`, in the same style as the existing ones.
- Don't change app behaviour unless the phase asks for it. If you find a real bug or security hole along the way, **stop and tell me** before fixing it.
- Follow AGENTS.md, including reading the Expo v57 docs before writing app code.

---

## Phase 1 — Automated checks (CI)

There are currently no tests and nothing runs when code is pushed.

1. Add a GitHub Actions workflow that runs on every pull request and every push to `main`: `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`.
2. Set up Jest with `jest-expo` for the app, with one simple example test, and add an `npm test` script.
3. Set up database tests with the Supabase CLI and pgTAP (`supabase start` + `supabase test db`), with one example test, and run them in CI too.
4. Make sure the build fails when any check fails.

Note: typecheck and lint don't pass yet (Phase 4 fixes that). Set up the workflow anyway and tell me which checks currently fail.

## Phase 2 — Security rule tests

Write pgTAP tests using two test users plus an anonymous user. They should prove that:

- a user can't read another user's DMs, swipes, drafts, backup codes or points ledger;
- a user can't change their own points balance or ad account balance/status;
- a private account's posts aren't visible to non-followers;
- secret audience-group posts never appear in the deck, search or public links, and group membership stays hidden;
- under-18 accounts can never be targeted by ads;
- anonymous users can only call the intended public functions (`get_public_post`, `get_public_profile`, `get_public_profile_posts` and the other deliberate ones).

Each test must fail if the rule is broken. Add tests only, with no behaviour changes. If any test reveals a real hole, stop and report it.

## Phase 3 — Two small backend security fixes

1. **Fail closed on webhook secrets.** In `supabase/functions/story-reaper/index.ts` the secret check is skipped when `PUSH_WEBHOOK_SECRET` is empty (`if (SECRET && ...)`). Make every function that checks a shared secret (`send-push`, `story-reaper`, `r2-sync` and any others) return 401 when the secret env var is missing or empty. Move the constant-time comparison from `feedback-screenshots` into `_shared` and use it everywhere a secret is compared. Add a Deno test for the helper.
2. **Limit backup-code guesses in `mfa-recover`.** Record failed attempts per user in a new locked-down table (RLS on, no client access, explicit grants only). After 5 failures in 15 minutes, refuse attempts for that user for 1 hour and return a clear error. Send the user a security notification like the existing new-login alert. Include a migration, a rollback script and a test for the lockout.

## Phase 4 — Tidy-up (no behaviour changes)

1. Fix the typecheck error about the `@/global.css` import in `constants/theme.ts` by adding the right type declaration.
2. Fix all `expo lint` errors and warnings (currently 14 errors and 4 warnings). Explain any "setState in effect" fixes, because they can change how a screen behaves.
3. Run `npm audit --omit=dev` and apply safe fixes. Don't use `--force` and don't upgrade Expo. Tell me what's left and whether it affects the app on phones.
4. Update the stale docs:
   - `docs/launch-readiness.md` still says ads consent is pre-ticked at signup. The code (`app/(auth)/signup/identity.tsx`) already has it OFF by default.
   - `supabase/SECURITY-REVIEW.md` mentions a `ledger_insert_own` policy that no longer exists. Inserts are revoked and only the trigger writes the ledger.

By the end of this phase, CI should be fully green.

## Phase 5 — Project rulebook

Rewrite `AGENTS.md` (which `CLAUDE.md` points to) as the rulebook for this project. Keep it under 150 lines. Keep the existing Expo note, then add:

- a short map of the folders: `app`, `components`, `lib`, `hooks`, `modules`, `supabase/functions`, `supabase/migrations`, `supabase/rollback`, `scripts`, `docs`, `web`;
- the security rules this codebase follows:
  - every new table gets RLS;
  - new functions are revoked from public/anon/authenticated and granted explicitly;
  - client code never uses the service role key;
  - webhook functions fail closed and use the shared constant-time compare;
  - minors are never ad-targeted;
  - swipe attribution and the points ledger rules in SECURITY-REVIEW.md;
- every migration needs a rollback script;
- every change must pass typecheck, lint and tests before it's done, and security-relevant changes need a pgTAP test;
- `docs/launch-readiness.md` must be updated whenever a launch item changes;
- never touch the production Supabase project from a dev session.

## Phase 6 — Load test and deck performance

From `docs/launch-readiness.md` section 9: the 1,000-user seed was never run, and a cap on the deck's candidate pool is recommended.

1. Write a seed script that creates about 1,000 test users through the admin API in batches that avoid the email rate limit. Seeded users can skip email confirmation. Give them realistic follows, posts, swipes, comments and DMs.
2. Run it **only** against a local Supabase or a Supabase branch, never production.
3. Measure `get_deck`, the friends feed, search and notifications.
4. Add the recommended candidate-pool cap to the deck, keeping results sensible.
5. Measure again and write the before/after timings into `docs/launch-readiness.md`.

## Phase 7 — Final launch checklist

Don't change code in this phase. Read `docs/launch-readiness.md` and give me a plain-English checklist of everything still left before launch, split into:

- **things I (Saj) must do**, such as real legal text (Terms, Privacy, Guidelines, Ads, Online Safety Act) reviewed by someone qualified, App Store and Play Console steps, IAP products, Stripe keys, and Sentry alert rules and PostHog funnels in their dashboards;
- **things you can do**, such as confirming staged migration `20261201200000` (renamed from `20261125400000` in Phase 1) is ready to apply, and preparing the next native build after the IAP change.

For each item, say why it matters and roughly how long it takes.

---

**Start with Phase 1 now.**
