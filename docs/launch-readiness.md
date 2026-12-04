# Phixr launch readiness (build brief Part 10)

_Date: 25 Nov 2026. Dev project: FameApp (yslrmejkaivqjvbuqfdc), Postgres 17._

## 1. What exists (Parts 1–9, all merged)

1. **Settings & trust** — every tunable in `platform_settings` (server-only vs client-visible), view-event ingest, bot detection + bot-cleaned analytics.
2. **Feeds & ranking** — friends-feed hearts, affinity learning, quality-ranked deck with a guaranteed explore quota.
3. **Creator dashboard** — daily rollups, per-post insights with drop-off curves, tips engine, creator overview.
4. **Audience groups & like privacy** — secret group audiences, delayed+grouped like notifications, quiet likes.
5. **Points & boosts** — quality-weighted earning, comment-ring detection, points-paid boosts with a labelled deck slot.
6. **Teen safety & moderation** — under-13 refusal, minor privacy defaults, teen shields everywhere, rule-based text moderation with strikes, OSA transparency, CSAM escalation process.
7. **Search v2, map, businesses** — venue-aware full-text search, map view with clustering, business accounts + venue claims, sponsored search.
8. **Ads platform** — ads as posts, consent-walled targeting (18+ only), 15-minute billing, advertiser reports (adults-only, 50-floor), self-serve ads manager (phixr-ads repo), admin oversight.
9. **Paid partnerships & earnings** — ASA-first labels with brand approval, brand stats, promo-post nudge, flag-gated earnings ledger + payouts schema.

## 2. Cold start (10)

- Deck empty state already existed ("You're all caught up" + refresh); get_deck's explore quota + backfill mean the deck serves content whenever any exists.
- **NEW: featured starter creators** — `featured_creators` (admin-managed from the user page in fame-admin, audited, under-18s refused by trigger). Featured creators lead `recommended_accounts` and get a settings-driven (`featured_creator_boost`) lift in **brand-new** users' decks (viewers with no learned interests). Verified live (F1–F4): minor refusal, featured-first suggestions, featured post topping a new viewer's deck, unchanged decks for existing users.

## 3. Performance (10)

Seeded 10,000 approved public posts (+10k tags, 10k quality rows, 10k daily-stat rows, 3,000 swipes), measured warm server-side on the dev instance, then deleted the seed completely:

| Query | Warm timing |
|---|---|
| `get_deck(20)` — viewer with ~7,000 live candidates | **~275–325 ms** |
| `get_deck(20)` — brand-new viewer | ~30 ms |
| `search_posts('coffee')` over 10k posts | ~30 ms |
| `get_creator_overview()` (10k-post creator) | ~45–48 ms |
| `get_post_insights(post)` | 7–13 ms |
| `recommended_accounts(10)` | ~2 ms |

- The deck's ~300 ms is dominated by ranking arms, not the base scan (~50 ms for 7k candidates). Fine for the 10–12-user cohort; **recommendation before public scale**: add a settings-driven recency cap on the candidate pool and revisit the explore arm's per-post tag partition.
- ~~Gap vs the brief: the 1,000-user dimension couldn't be seeded.~~ **DONE (launch Phase 6, 2026-12-01)** — see §3b below.

## 3b. 1,000-user load test + candidate-pool cap (launch Phase 6, 2026-12-01)

The 1,000-user seed now exists: `scripts/seed-load-test.js` creates the users
through the **auth admin API** (emails pre-confirmed, so no email rate limit)
and a deterministic population around them — 1,000 profiles (~10% minors,
~15% private), ~4,900 posts, ~24k accepted follows, ~79k swipes, ~15k
comments, ~600 DM threads (~8.4k encrypted messages) and ~5.8k
trigger-generated notifications. It refuses to run against anything that
isn't localhost (a Supabase **branch** needs an explicit env flag; production
is never allowed). Timings via `scripts/measure-load-test.sql`: 20 random
seeded adults × 3 runs per function, called exactly as the app calls them.

The recommended **candidate-pool cap** is in (migration `20261201230000`):
the ranking arms read only the newest `deck_candidate_cap` eligible posts
(default 2000, floor 100, tunable in `platform_settings` without an OTA).
All safety filters run before the cap; swiped posts are excluded before it,
so heavy swipers refill with older posts; **boosts bypass the cap** so a paid
boost on an older post still serves. All 107 pgTAP tests pass with it.

| Function (local stack, warm, p50 / p95 of 60 runs) | Before cap | After cap (2000) |
|---|---|---|
| `get_deck(20)` | 121 / 186 ms | **92 / 124 ms** |
| `get_following_deck(20)` | 9.1 / 12.7 ms | 8.6 / 12.4 ms |
| `search_posts('sunrise')` | 31.6 / 47.4 ms | 30.3 / 43.4 ms |
| `get_notifications(30)` | 0.5 / 0.8 ms | 0.4 / 1.2 ms |

At this size the pool (2000) covers ~40% of eligible posts, hence the modest
−25% p50 / −33% p95; the real point is the **bound**: deck cost now stops
growing with the post table. The explore arm's per-post tag partition (the
other §3 recommendation) is still open, and matters only past this scale.

## 4. Security & privacy review (10)

Checked: Supabase security advisors, every function's EXECUTE ACL, RLS policies on the sensitive tables, column grants, plus live probes. **Two real findings, both fixed:**

1. **Function grants (fixed, `20261125380000`)** — ~117 definer functions were executable by `anon`, and internal helpers — including `_award_to`, the uncapped points writer — by any authenticated user via PostgREST. Now: anon keeps exactly 6 deliberate pre-auth functions (anonymous feedback, signup handle check, public share pages); internals/trigger functions revoked from all client roles; default privileges changed so future functions start with **no** client EXECUTE. Verified live: `_award_to` refused for a signed-in user, capped award RPCs still work, aclexplode audit clean.
2. **Profiles column leak (fix staged, `20261125390000` + `20261201200000`)** — any signed-in user could SELECT any profile's `date_of_birth`, `search_location` (exact coordinates), points, consent and terms data. Fix: column-level SELECT (public columns only) + `get_my_profile()` for own-row reads. The function half is applied and the app now uses it; **the revoke half (`…200000`) must be applied only after every distributed client has this build** — older clients `select('*')` and would break. UPDATE was already column-restricted (verified: DOB/consent/verified/points not client-writable).

3. **Private accounts' "Everyone" posts (found 2026-12-02 testing an under-18 account; fix staged, `20261202100000`)** — account privacy and each post's audience were separate, so a private account (every under-18 starts private) could still post to "Everyone", and those posts were readable by any signed-in user and appeared in the deck, search, Local, the map, tags and Trending. Fix: the database stores a private account's "Everyone" post as "Followers"; going private turns existing "Everyone" posts into "Followers" (remembered, so going public can bring them back); existing private accounts' posts converted. The app no longer offers "Everyone" to a private account. Tested in `99c_private_means_followers_test.sql`.

4. **Under-18 safety defaults vs Ofcom ICU F1 (found 2026-12-02; fix staged, `20261202110000`)** — under-18s were suggested to other under-18s and shown people suggestions; adults could request to follow a teen and, if the teen was public, see their profile, posts, stories and share links; teens could get message requests from teens they didn't know; teen posts could carry an area. Fix: no people suggestions to or of under-18s; adults can't follow under-18s (the teen invites them instead); an adult who isn't an accepted follower sees a teen as private (name and photo only); share links never show a teen; under-18s are only put in chats by people they follow and who follow them back; teen posts carry no place or area; warnings when a teen accepts a follower or starts a first chat (ICU F2.3/F2.4). Follower lists were already own-only. Tested in `99d_teen_safety_rules_test.sql`. **Follow-up (`20261202120000`, PR after 146):** under-16s need a parent to go public — by the parent's own Phixr account, or an emailed link where the parent gives name, relationship, email and date of birth (18+); the parent can withdraw. 16–17s get a warning before going public (ICU F2.2). **Launch item:** the parent email needs a sending service (Resend: account, joinphixr.com DNS records, `RESEND_API_KEY` secret) — until then the email route says it can't send and the account route still works. Tested in `99e_parent_approval_test.sql` and `_shared/parent-approval_test.ts`.

5. **Teen rules by country (`20261202130000`, 2 December 2026)** — the teen rules from items 3–4 now follow the person's country: one Phixr standard everywhere, extras (adults can't follow teens, no teen suggestions, friends-only chats, no location, public-to-teens-only, parent approval) only where a country's law needs them. UK set to the coming under-16 ban (min age 16) plus Ofcom ICU F1 defaults. Countries needing parental consent to join (Brazil, India, five US states) are closed below that age until a parent-consent sign-up exists. **Launch item:** a lawyer to confirm the table in `docs/country-teen-rules.md`. Tested in `99f_country_teen_rules_test.sql`.

6. **Parent-consent sign-up (`20261202140000`, 2 December 2026)** — where a parent must agree before a child joins (Brazil, India, Florida, Georgia, Tennessee, Mississippi, Nebraska), the child can sign up but the account waits — invisible, unable to post, follow, comment or message — until a parent agrees by their Phixr account or an emailed link. Unanswered waiting accounts are deleted after 14 days; parents can pause or delete later. India: consent only from the parent's own Phixr account, and no behavioural tracking of under-18s (Home doesn't learn from their activity; analytics off). **Launch item:** a lawyer to confirm the India approach. Tested in `99g_parent_consent_signup_test.sql`.

7. **Overnight hold for under-18s (`20261202150000`, 2 December 2026)** — teens' pushes wait 10pm–7am in their own time zone everywhere (the app now sends the phone's time zone); alerts still land in the bell; security alerts always come through. Quiet hours now use local time instead of UK time. (The push function's permission to run the quiet-hours check is now written into the migrations; live already had it.) Tested in `99h_teen_overnight_hold_test.sql`.

8. **Age-rules review fixes (`20261202160000`, 2 December 2026)** — from `docs/review-age-rules-2026-12-02.md`: adults' @mentions no longer reach teens who don't follow them; likes, swipes, comments and reactions need the same visibility as reading the post; under-18s can't change their country; waiting accounts can't swipe, like, react, invite, add highlights/links, join chats or edit their name/bio; no sensitive posts in teens' Following deck; teens never in likers lists; teens offered areas only (no named places) everywhere; analytics never starts for no-tracking teens. Tested in `99i_age_rules_fixes_test.sql`.

Re-verified holding: left swipes readable only by their owner; group membership owner-only; post locations coarse cells only; minors never in advertiser/brand data; minors can't be featured/targeted/boosted-at.

Advisor notes for Saj (dashboard, not SQL): enable leaked-password protection (HaveIBeenPwned) in Auth settings; `pg_net` sits in the `public` schema (move only with care — cron jobs use it).

## 5. Monitoring (10)

- **Sentry**: client + edge functions wired with PII scrubbing (existing). _Saj to do in sentry.io: create alert rules (new-crash, crash-rate spike) and set notification channels — no code needed._
- **PostHog funnels** (count-only, no PII, opt-out honoured): `signup_started` → **`signup_completed` (new)** → `first_swipe` → `first_post` → **`first_boost` (new)**, plus first_comment/share. Build the funnel dashboards in PostHog once events flow.

## 6. Legal (10)

In-app, reachable from Settings → Legal: Terms, Privacy, Community Guidelines, **Advertising policy (new)**, **Online safety / OSA statement (new)**. All five are structured placeholders — **Saj supplies the real text before launch** (the privacy placeholder now lists the Parts 8–9 ad/partnership/earnings data points it must cover). `TERMS_VERSION` re-prompt mechanism already works.

## 7. App store (10)

- **Builds**: iOS build 6 submitted to App Store Connect (TestFlight after processing); Android build 7 (.aab) on EAS, `eas submit -p android` when wanted. **Both predate Parts 9–10's JS and the IAP module — cut one more build when Part 10 merges** (it will be build 8 / versionCode 9) and publish OTAs against its runtime thereafter.
- **IAP (built this part)**: boosts purchasable with money end-to-end — `expo-iap` module + config plugin, purchase flow in the boost composer (hidden behind `iap_enabled` = 0), `iap-validate` edge function (deployed; answers 503 until keys exist), `create_boost_from_iap` (service-role, replay-protected, verified live I1–I3), `iap_receipts` ledger for tax records.
- **Impression packages (2026-12-01, Saj's pricing)**: boosts are now sold as impression targets, not days — six consumables `phixr.boost.{mini,basic,standard,premium,business,maximum}` = 1k/2k/5k/10k/25k/50k impressions at £2.99/£4.99/£9.99/£19.99/£49.99/£99.99, created as DRAFTS in both stores. Migration `20261202000000_impression_boosts` (deck stops at target, ingest ends the boost, pro-rata points refunds; pgTAP `65_impression_boosts_test`). **Apply the migration to prod together with the build 8 rollout** — build 7's composer still buys by `_days` and breaks against the new function. Points path: `boost_points_per_1k` (100).
  **Activation checklist**: ~~create consumables in both stores~~ **DONE as drafts 2026-12-01** (Play products need one-click Activate before purchase testing) → set `GOOGLE_PLAY_SA_JSON` (Android) — iPhone needs no key any more → sandbox-test a purchase → flip `iap_enabled` to 1. **iPhone check rebuilt (2026-12-04):** expo-iap hands over StoreKit 2's signed JWS record, which the old verifyReceipt call rejected; `iap-validate` now verifies it itself (`_shared/apple-jws.ts`: chain pinned to Apple Root CA - G3, Apple's OIDs, ES256 signature, bundle id, product, not refunded; Deno tests). **Before public launch set `iap_allow_test_purchases` to 0** — while it's 1, TestFlight sandbox and Google licence-tester purchases (which cost nothing) count. Saj: enrol in Play's 15% service-fee tier.
- **Promote on the map (2026-12-04, Saj)**: businesses buy a sponsored map/search spot for one of their verified places, shown only to people within 1/5/10/25 miles of it, 1–4 weeks. Web: £15/£25/£40/£75 a week (`sponsor_week_price_pence`, changeable without an update) on joinphixr.com/promote with Stripe (`sponsor-checkout` + `stripe-webhook`, signature-checked, fails closed). App: four consumables `phixr.sponsor.{area1,area5,area10,area25}` (one week each; iPhone buys N at once, Android one per purchase) through `iap-validate`. Migration `20261204100000_map_sponsorship` (orders, area rule, 1 pin while browsing, taking turns; pgTAP `99u`). Admin: fame-admin → Sponsored shows area, payment and an Orders table.
  **Activation checklist**: Stripe account → set `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` (webhook endpoint `…/functions/v1/stripe-webhook`, events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`) → deploy `stripe-webhook` with `--no-verify-jwt` → flip `stripe_enabled` to 1. In-app: create the four products in both stores (Play: leave multi-quantity off; Android buys one week at a time) → same IAP checklist as boosts above.
- **Listing**: description, screenshots, and the privacy nutrition label are Saj-side. Nutrition-label guidance from what the app actually collects: Contact info (email) — account; Location (coarse, user-chosen centre) — app functionality; Photos/videos — user content; Identifiers (user id) — analytics (opt-out exists); Purchases (when IAP goes live). No tracking across apps; no precise location.

## 8. fame-admin (10)

Responsive pass done: below 800px the sidebar becomes a wrap-around top bar and tables scroll horizontally — every page usable on a phone. Featuring + earnings + promo-hint controls all live on the user page / nav.

## 9. Known gaps (launch blockers in bold)

- **Legal text is placeholder** (Terms/Privacy/Guidelines/Ads/OSA) — Saj supplies before launch.
- **Staged migration `20261201200000`** (profiles column privacy) — apply once the Part 10 build is the only client in use.
- **One more native build** needed after Part 10 merges (IAP module changed the runtime fingerprint again).
- IAP activation checklist above (products, keys, sandbox test). **Set `iap_allow_test_purchases` = 0 at launch.**
- ~~Pre-ticked ads-consent at signup~~ **RESOLVED**: the signup screen now starts the personalised-ads choice OFF (`app/(auth)/signup/identity.tsx`); consent is an explicit opt-in, in line with ICO guidance.
- Stripe: advertiser top-ups and creator payouts both wait on keys (manual credits / flag-off meanwhile). Promote on the map's website payments also wait on the Stripe keys (`stripe_enabled` = 0 until then; the page says "opens soon").
- ~~Perf: 1,000-user seed not run; deck candidate-pool cap recommended~~ **DONE** (launch Phase 6): seed script + measurements in §3b, cap live as `deck_candidate_cap` (default 2000).
- Google Business Profile OAuth for venue claims still manual (API access pending).
- **Places need a walkthrough video to be approved** (Saj, 2 December; `20261202090000_place_needs_video`). "I'm here now" and a photo of the inside could come from a customer or a worker, so approving a claim or an added place now needs a live video recorded in Phixr: the five numbers, the street and sign, then a staff-only area and something only the owner has. A bill or lease is optional. The portal makes reviewers tick what the video shows before Approve works. Still open: a claim on a listed place can be approved before its company is (found 2 December, waiting on Saj).
- ~~Onboarding's "people to follow" (`get_suggested_accounts`) could suggest a minor to an adult, and suspended accounts~~ **RESOLVED** (found 2 December, fixed in `20261202080000_people_to_follow`): it now has the same teen shield and active-account check as `recommended_accounts`, pinned by `99_people_to_follow_test.sql`.
- **Sign-up and confirm emails land in Hotmail junk** (found 2 December). Progress 3 December: Supabase's account emails now go through **Resend** (smtp.resend.com, the verified joinphixr.com domain, DKIM/SPF/DMARC all pass), with branded templates kept in `supabase/templates/` (also saved on the live project); mail-tester scores them **10/10**. Hotmail still junked the first one: that's the new domain's reputation, which only builds with time and real, wanted mail. The app now tells people to check Junk or Spam wherever it says an email was sent. Before launch: re-test weekly from an untrained Outlook.com "observer" address (never mark it Not junk), optionally run an inbox-placement test (e.g. GlockApps), and check the shared Resend account's daily limit/plan.
- **Signing in with a username** (added 3 December): the login, Add account and Forgot password boxes take an email or a username. The `handle-login` server function looks the email up and signs in on the server, so a username is never turned into an email on anyone's phone; it counts wrong tries itself (5 per username / 20 per address in 15 minutes; 3 reset emails per username an hour). Two things to know before launch: (1) every username sign-in reaches Supabase from the server's address, so they share one sign-in allowance (about 1,800 an hour, bursts of 30) — fine now; if usernames become the usual way in, turn on Supabase's "IP address forwarding" and send the person's address with a secret key; (2) iPhone offered a saved password for the old lovefame.co.uk because the app doesn't yet name joinphixr.com for passwords — add `webcredentials:joinphixr.com` to the app and the site's apple-app-site-association in the next native build.
- **Teen rules found by the Group B iPhone tests** (3 December, fixed): India's no-tracking rule had also stopped Home learning for adults there, and a UK teen could start a chat with a teen abroad they didn't follow both ways. Both fixed in `20261203140000_teen_rule_age_checks` (pgTAP `99n`).
- **Camera round on iPhone** (3 December, fixed): proof videos now ask for five single digits ("4 7 1 9 3", `20261203150000_proof_single_digits`) instead of two-digit numbers; the recorder shows "Step 1 of 2" with one button that reads Next step, then Finish; "Your request" and "Your application" close with an X; the sticker tray's handle can be dragged up and down as well as tapped; and a tick just given or taken away shows without restarting the app. Follow-up the same day: the person video is one step with just Finish, and "Record your video first." goes once a video is added. Checked that proof videos keep their sound (AAC track, speech audible). **Tap to focus** on iPhone didn't refocus on a second tap; the fix (a fresh one-off focus each tap, back to automatic once the scene changes) is in `patches/expo-camera+57.0.6.patch` and only arrives with the **next native build** — test it then.
- **Native build 17 (iOS) / 20 (Android)** (Saj, 3 December): carries the tap-to-focus fix and password autofill for joinphixr.com (`webcredentials:joinphixr.com`, plus the website's apple-app-site-association), and gets ready for later features so they can arrive by update: **video calls and going live** (LiveKit: `@livekit/react-native`, its WebRTC and Expo plugins; calls will ring by a normal notification, no CallKit), **voice notes** (`expo-audio`, no background audio), **Face ID** (`expo-local-authentication`), **Save to Photos** (`expo-media-library`, save-only), **"Rate Phixr"** (`expo-store-review`) and **screenshot alerts** (`expo-screen-capture`). Nothing uses them yet. Android blocks broad photo/video/audio access, media location and draw-over-apps, which Phixr doesn't need (Play's photo rules). Before any of these features ship: a teen-safety design for calls (under-18s at least friends-only, never with adults), a LiveKit account and a token server function, and updating the store privacy answers (voice notes are audio files).
- **Business proof from the batch 2 iPhone tests** (Saj, 3 December; `20261203160000_proof_two_clips`): a business application **can't be sent without a live video** (a new "Show it's real" step before Check and send; documents still help). Business and place videos are **two clips back to back**: the numbers to the selfie camera, then the camera turns round for the business or the walk-through. Clip 2 must start within 30 seconds of clip 1, only once, and staff see the two together (fame-admin). Finish now asks "Have you shown everything?" first, and Areas suggests real towns as you type. A person's tick video stays one selfie clip. The CQC box was taken out on 1 December (PR 115), so test 83 is out of date. Not yet tried on Android: turning the camera round between clips.
- **Bug reports 115, 116, 124–129** (3 December): in Search, back while typing now closes the search instead of leaving the page, and a **Map** chip sits next to Accounts; "People you might like" closes with the person icon or a second tap on Following, and Done shows when there's nobody to suggest; "How will you use Phixr?" has a back arrow (finish later: go to another account or sign out); posts you've liked show a small orange heart on tag pages, Trending and Search, refreshed on return; and Trending puts posts you've already liked or skipped below everything you haven't seen (`20261203170000_trending_seen_sinks`, tunable via `trend_seen_liked` / `trend_seen_skipped`).
- **Like counts on grid tiles** (Saj, 3 December): Search, Trending and tag pages show "♥ 23" bottom-right on each picture, hidden for anyone with "Hide like counts on other posts". Those lists now also respect "Hide my like counts" (`20261203180000_hidden_like_counts_in_search`): before, they sent the real number even when the owner had hidden it. Owners still see their own.
- **New tab bar** (Saj, 3 December): Home · Following · Camera · **Discover** · Profile. Search and the map are a tab now (they're Phixr's main draw), opening on the grid or on the map if that's where you were last. Messages left the tab bar for a speech-bubble icon top right on Home, Following, Discover and Profile, with the orange unread number on it. `/search` links forward to Discover; message notifications still open the chat.
- Part 5 `award_message_activity` (DM reply points) still untested end-to-end on devices (needs two phones).
- Sentry alert rules + PostHog funnel dashboards: console-side setup.
- Apple ITMS-90725 (informational, on build 6): built with the iOS 26.5 SDK; from **April 2027** Apple requires the iOS 27 SDK (Xcode 27). Nothing to do now — eas.json uses the default build image, so this resolves itself with the next Expo SDK / EAS image upgrade, which must happen before April 2027 anyway.

---

# Brief 2 addendum (Parts 11–17, 2026-11-25)

## 10. App Privacy "nutrition label" — delta for the next submission

Everything below is NEW data since build 8 (which covered Parts 1–10). Phixr still
does **no cross-app tracking** — engaged/similar ad audiences (Part 13) use only
first-party, on-platform behaviour behind explicit personalised-ads consent, so the
"Data Used to Track You" section stays EMPTY and App Tracking Transparency is still
not required.

Declare / confirm in App Store Connect → App Privacy:

| Data | Label category | Linked to identity | Purpose | Notes |
| --- | --- | --- | --- | --- |
| Hashed device identifier (Part 11, `account_devices`) | Identifiers → Device ID | Yes | App functionality (security: multi-account integrity, new-login alerts, ban evasion) | Salted SHA-256 of a per-install keychain id; the raw id never leaves the device |
| Login alerts / sign-in device history (Part 14C) | Usage Data → Other | Yes | App functionality (account security) | Platform + first/last seen per account |
| Two-step login enrolment + backup-code hashes (14C) | Not a label item | — | — | TOTP secrets live with Apple-hosted auth (Supabase); codes stored only as SHA-256 |
| Interests / muted topics / learned weights (14A) | Usage Data → Product Interaction | Yes | App functionality, personalisation | Already partially covered by swipes in build 8's label — confirm "personalisation" purpose is ticked |
| Wellbeing preferences incl. quiet hours (14D) | User Content → Other | Yes | App functionality | Quiet window, auto-reply text, reminder minutes |
| Ad interaction for retargeting (13C) | Usage Data → Advertising Data | Yes | Third-party advertising (first-party data, no tracking) | Only for consenting adults; serving-time matching; advertisers never receive lists |
| Team membership & activity log (13A) | Usage Data → Other | Yes | App functionality | Business staff actions recorded for the business owner |
| Business insights (13E) | Not user-linked in output | — | Analytics | Stored with viewer id for daily dedupe but NEVER exposed; label as Analytics → Product Interaction, linked |

## 11. Apple guideline check (new features)

- **2FA / backup codes (14C):** no guideline issues; codes shown in-app, shareable to
  the user's own storage. Recovery is support-mediated (no SMS) — fine.
- **IAP (10) unchanged** by Brief 2; boosts still Apple IAP, advertiser top-ups are
  web-only (Stripe) and the app never links out to purchase — compliant with 3.1.1/3.1.3(b).
- **UGC (1.2):** moderation, blocking, reporting all pre-date Brief 2; Part 17 closed
  the scheduled-publishing moderation bypass, strengthening the 1.2 story.
- **Ads (2.5.14 / 5.1.1):** personalised ads remain consent-gated; the per-ad
  "Why am I seeing this" text now covers engaged/similar honestly.
- **Weekly digest + login-alert pushes (14C/15):** Apple requires opt-out for
  marketing-ish pushes — the digest has an in-app toggle and a daily push cap; fine.
- ~~Pre-ticked ads-consent at signup~~ **RESOLVED**: signup now defaults the
  personalised-ads choice to OFF (explicit opt-in), closing the flagged ICO risk.

## 12. Brief 2 security review (Part 17) — outcome

Checked with impersonated test accounts against dev: account-switching isolation
(cross-account reads all empty), team roles (refusals + instant removal), 2FA gates
(admin seats, payouts), retargeting privacy (floor, stamp, serving-time matching),
collab/highlight audience rules, group-membership secrecy (member can see a group
post but never the group, membership or post→group link; groups posts unreachable
from deck/search/public links), and the anon API surface (exactly 6 functions).

**Found and FIXED in `20261125600000_p17_security_hardening`:**
1. `ad_accounts.balance_pence`/`status` were client-writable → self-credited ad money. 
2. `ad_sets.audience_validated_at` client-writable → 50-person-floor bypass; also
   audience changes now clear the validation stamp.
3. Direct `comments` INSERT skipped add_comment's limits/hidden words.
4. Direct `swipes` INSERT/DELETE skipped record_swipe/undo accounting.
5. Scheduler trusted client-written draft `media_status` → a forged draft could
   publish flagged or someone else's media; verdicts are now locked in server-side
   at save time (`server_media_status` trigger) and re-checked at publish.
6. Dead write grants revoked (venues, pipeline_verdicts, handle_history, …).

## 13. Brief 2 performance (dev project, 2026-11-25)

- Scheduled publishing under load: 150 due drafts drained in 3 cron passes,
  ~90–106 ms per 50-draft pass (every one published, zero stuck).
- Account switching: server calls after a switch total <2 ms
  (get_my_profile 0.6 ms, get_client_settings 0.2 ms); Part 11 measured the full
  on-device switch as effectively instant (SecureStore session swap).
- Content calendar query: 0.5 ms with 150 rows.
- A/B report over 60 days of impressions: 11 ms.
- get_deck (now with muted-topics + hide-likes joins): 62 ms at current data size.
