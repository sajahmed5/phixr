# Phixr — the rulebook

Rules for anyone (person or agent) working in this repository. `CLAUDE.md`
points here. When a rule here conflicts with habit, the rule wins.

## Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/
before writing any app code. APIs you remember may be gone or renamed.

## Map of the folders

| Folder                | What lives there |
| --------------------- | ---------------- |
| `app/`                | Screens (Expo Router). File path = route. |
| `components/`         | Reusable UI, grouped by feature (`deck/`, `comments/`, `ui/`…). |
| `lib/`                | Client logic: Supabase calls, formatting, upload, analytics. One file per concern. |
| `hooks/`              | Small shared React hooks (theme, colour scheme). |
| `modules/`            | Native code (`phixr-video`: trim/compress). Changing it changes the runtime fingerprint → needs a new native build, not just an OTA. |
| `supabase/functions/` | Deno Edge Functions. `_shared/` holds helpers every function may use. |
| `supabase/migrations/`| The database, built from scratch in filename order. CI replays ALL of them. |
| `supabase/rollback/`  | One `_down.sql` per migration, same number, run manually in reverse order. |
| `supabase/tests/`     | pgTAP tests (`supabase test db`). |
| `scripts/`            | Build/ops scripts (legal site, media + transcode workers, EXIF check). |
| `docs/`               | Plans, store/compliance notes, `launch-readiness.md`. |
| `web/`                | The joinphixr.com landing page. |

## Security rules (non-negotiable)

- **Every new table gets RLS** — `enable row level security` in the same
  migration that creates it, before any data can land in it. A pgTAP test
  pins "every public table has RLS" and will fail your build if you forget.
- **New functions are locked down explicitly**: `revoke all … from public,
  anon, authenticated` first, then `grant execute` only to the roles that
  need it. The anon surface is pinned to an exact list in
  `supabase/tests/database/60_anon_surface_test.sql`; widening it means
  updating that test in the same change, deliberately.
- **Client code never uses the service role key.** The app ships with the
  publishable/anon key only. Anything needing service role lives in an Edge
  Function or a `security definer` database function.
- **Webhook-style functions fail closed** and compare secrets with
  `supabase/functions/_shared/secret.ts` (`secretMatches`): an unset or
  empty secret authorizes nothing, and the comparison is constant-time.
  Never compare a secret with `===`.
- **Minors are never ad-targeted.** Targeted/personalised ads, boosts,
  featured placement, ads consent and ad accounts are all 18+ — enforced in
  the database, tested in `50_ads_minors_test.sql`. Minors may receive only
  broad, unpersonalised ads. Keep it that way.
- **Swipe anonymity** (SECURITY-REVIEW.md rule 1): no policy, view or
  function may ever reveal to a post's owner who **skipped** (swiped left),
  or anything swipe-attributable beyond the one exception below. Never write
  anything swipe-attributable into the owner's `points_ledger`.
  *Exception (Saj, 2 December 2026):* the owner's likers list
  (`get_post_likers`) shows who **liked** their post, including by swiping
  right — except people who chose "Hide my likes" and **never under-18s**.
- **The points ledger is append-only** (SECURITY-REVIEW.md rule 2): clients
  cannot insert, update or delete ledger rows, and cannot write
  `points_balance` / `points_lifetime`. Points move only through the
  `award_points` gateway; corrections are new negative rows, never edits.

## Database changes

- Migrations apply in filename order **on a fresh database** — CI builds one
  from zero on every push. A migration may not reference anything a
  later-numbered migration creates, two files may never share a version
  number, and `pg_temp` helpers must `drop function if exists` their earlier
  selves (the CLI runs every migration in one session).
- **Every migration gets a matching rollback script** in
  `supabase/rollback/`, same version number plus `_down`, in the same style
  as the existing ones.
- Test against a local stack (`supabase start`) or a Supabase branch.

## Definition of done

A change is finished only when **all** of these pass:

```
npm run typecheck   # 0 errors
npm run lint        # 0 problems
npm test            # Jest
supabase test db    # pgTAP, against a local stack
```

- Security-relevant changes (RLS, grants, visibility, money/points, minors)
  also need a **pgTAP test** that fails if the rule is broken — with a
  positive control so a broken fixture can't pass silently.
- Edge-function helpers get Deno tests (`deno test supabase/functions/_shared/`).
- CI (`.github/workflows/ci.yml`) runs all of the above on every PR and
  every push to `main`; keep it green.

## Housekeeping

- **`docs/launch-readiness.md` is kept truthful**: whenever a launch item
  changes (fixed, resolved, newly discovered), update it in the same PR.
- **Never touch the production Supabase project from a dev session** — no
  queries, no migrations, no function deploys. Production changes are their
  own deliberate, announced step.
- Explain changes in plain English in commits and PRs — the reader is not
  assumed to be a professional developer.
