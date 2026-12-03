# Age rules review — 2 December 2026

Two independent reviews (database and app), then each server finding re-checked by Claude on the
local database in a rolled-back transaction. Test plan: tests 281–351 in the test list artifact.

## Confirmed on the database

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | High | An adult can **@mention** any teen and the teen gets an alert (`notify_mentions`). | Teens are only alerted to mentions from people they follow. |
| 2 | High | Knowing a post's ID, an adult can **like, comment on or react to** a UK teen's post they can't see (`record_swipe`, `add_comment`, `toggle_reaction`); the teen is notified. | Those functions check the same visibility as reading the post (teen shield, sensitive, active account). |
| 3 | High | A teen can **loosen their country rules**: change home country (3 a month) and open the app once over a VPN; adults then see a non-UK teen. | For under-18s, any country they've had or been seen in during the last 30 days still counts. |
| 4 | Medium | A **waiting account** can still send follow invites, like posts, react, edit bio/name, add highlights and links. | Extend the waiting-account block to those. |
| 5 | Medium | **Following deck** (`get_following_deck`) doesn't filter sensitive posts for minors (captions leak; media is blocked). | Add the sensitive filter. |
| 6 | Low | `_teen_shielded_from` / `_teen_rule` are callable by signed-in users, so they reveal whether someone is under 18. | Return nothing useful about other people, or wrap in the policy only. |
| 7 | Low | A teen can choose any time zone and dodge the overnight hold. | Accept (low risk) or sanity-check against their country. |
| 8 | Staged | The waiting profile-lock migration (`20261201200000`) would let any signed-in user read `age_band` and `account_status`. **Not on live today** (checked). | Remove those two columns from its grant before applying. |

## App

| # | Severity | Finding | Fix |
|---|---|---|---|
| 9 | High | Analytics starts (and identifies the user) before an Indian teen's no-tracking switch is known; switching off flushes queued events. | Start analytics for under-18s only after their switches are known; drop the queue when opting out. |
| 10 | High | Outside the UK, teens can pick a **named place**; its name stays on the post (only the venue link is refused). | Teens get areas only, everywhere. |
| 11 | Medium | Search shows adults the teens who follow them, with a follower count and a Follow button that fails vaguely in the UK. | Hide counts/button for shielded teens; plain error. |
| 12 | Low | Teen switches can show the previous account's after switching accounts. | Reset the hook on account change. |
| 13 | Low | Waiting screen stuck on a spinner if the status call fails (no sign out). | Show Sign out / Retry on error. |
| 14 | Low | Settings → Ask a parent offers email even where only a Phixr account is allowed. | Honour `consent_account_only`. |
| 15 | Low | "Switch to a business account" shows for teens; wording assumes UK rules in a few places; queued posts of a paused account show a raw error; tutorial skipped after a waiting account is approved; a UK teen's "Share profile" makes a link that won't open. | Small fixes. |

## Outside the brief (decision for Saj)

- `get_post_likers` shows a post's owner who swiped right on it in the deck. That's the likers list
  (with "Hide my likes"), but it conflicts with SECURITY-REVIEW rule 1 (swipe anonymity). It also
  shows teen likers to adult owners.

## Fixed (20261202160000_age_rules_fixes and app changes, same day)

All of 1–15 above, with Saj's decisions: under-18s can't change their country once set (staff can);
named places are never offered to teens anywhere (areas only); the likers list keeps showing owners
who liked, but never under-18s (rule 1 exception recorded in AGENTS.md). 7 (time zone) is accepted as
low risk. 6: `_teen_rule` is no longer callable by signed-in users; `_teen_shielded_from` must stay
callable because the posts read rule uses it. 8: age group and status removed from the staged lock.

## Found on the iPhone (country test accounts, 2–3 December) — fixed in 20261203100000_teen_test_fixes

- "X liked your post" could name an under-18 (the likers list didn't). Now it never does.
- The new-message and share lists offered teens to adults. Now they only offer people you can message.
- An adult's ⋯ menu offered "Share profile" for a UK teen (the link wouldn't open). Now hidden.
- A teen saw an adult's post count including a sensitive post hidden from them. Now left out.
- A UK teen trying to change country was told to "check your connection". The screen now shows the
  country as fixed, with "contact support".
- The waiting-for-parent screen kept the previous account's "We've asked…" after switching accounts.
- A teen accepting a follower was told "if you follow each other you can message" — wrong for adults.

Decided by Saj: a teen's comment on a public post stays visible to everyone, as on Instagram (test 359).
Decided by Saj (3 December): teens are never shown adults in people suggestions, in any country
(20261203110000_teen_no_adult_suggestions).

Found on the iPhone (3 December, test 373): outside the UK a teen's "areas only" picker offered nothing,
because the search only returned venues (towns have no place id and were dropped). Fixed: the picker now
also searches towns and areas (new `areas` action in the places function), labelled at town level only —
never a street, house number or postcode (`_shared/area-label.ts`, Deno-tested). Adults get towns too.
