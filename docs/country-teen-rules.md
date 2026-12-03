# Teen rules by country

Agreed with Saj, 2 December 2026: **one Phixr standard everywhere, plus extras only where a
country's law needs them.** The switches live in the database (`country_rules`, migration
`20261202130000_country_teen_rules`). Changing a country is a one-line update — no app release.
Every value below is a reading of news and official summaries as of December 2026, **for a lawyer
to confirm before launch in that country.**

## Which country's rules apply

The strictest of: the person's home country (and US state), the country their connection was last
seen in, and — for their own actions — the country they're connecting from right now. A UK teen on
holiday keeps the UK's rules; a visitor to the UK gets them while there; a VPN can only add rules.

## Everywhere (the Phixr standard, not switchable)

- Under-18s start private; 16–17s are warned before going public.
- Teens never see sensitive posts.
- No targeted ads, boosts, business accounts, ad accounts or earnings for teens.
- Teens are never suggested to adults, and teens' posts stay out of adults' discovery (Home,
  Search, tags, Local, map, Trending).
- Teens are never shown adults in people suggestions ("People to follow", Find people, sign-up)
  — Saj, 3 December 2026. Teens may be shown other teens unless the country switches that off.
- Teens and adults can't message each other.
- Teens may tag a place on a post (Saj, 3 December 2026 — like Instagram, so teens can share
  food pictures with each other), but never automatically: no location unless they search for a
  place by name for that post, after a warning; their phone's and photo's position are never used,
  not even for suggested tags. Adults never see teens' posts on place pages, the map or Local;
  other teens do. See "Location and UK law" below.

- Teens' notifications wait overnight, 10pm–7am in their own time zone (security alerts still come
  through; everything is in the bell). Covers the UK's planned midnight–6am curfew for 16–17s.

## The switches

| Switch | What it does |
|---|---|
| `min_age` | Youngest age that can join (13 minimum). |
| `teen_follow_invite_only` | Adults can't ask to follow a teen; the teen invites them. |
| `teen_no_suggestions` | No people suggestions to or of teens at all (teen to teen too). |
| `teen_dm_friends_only` | Only people a teen follows and who follow them back can start a chat with them. |
| `teen_no_location` | No place or area on teen posts at all. Off everywhere since 3 December 2026 (was on for the UK). |
| `teen_public_teens_only` | A public teen is public to under-18s only; adults who aren't accepted followers see name and photo; share links refuse. |
| `parent_public_below` | Under this age, going public needs a parent (by Phixr account or email). |
| `parent_join_below` | Under this age, joining needs a parent: the account waits — invisible, unable to post, follow or message — until a parent agrees (by their Phixr account or email). Unanswered for 14 days, it's deleted. The parent can later pause or delete it. |
| `parent_consent_account_only` | A parent must agree from their own Phixr account (identity and age Phixr already holds); no email route. |
| `teen_no_tracking` | No behavioural monitoring of under-18s: Home doesn't learn from their swipes, views or follows (interests they choose still count), and app analytics are off. |

## Values set now

| Where | Values | Why (to confirm) |
|---|---|---|
| **United Kingdom** | min 16; every teen switch on except `teen_no_location` (off since 3 Dec 2026) | Under-16 social media ban: regulations due by end of 2026, in force Spring 2027 ([GOV.UK](https://www.gov.uk/government/publications/fact-sheet-new-rules-to-protect-children-online/fact-sheet-new-rules-to-protect-children-online)). Phixr launches after, so follows it now. Ofcom safety defaults for child users (Illegal Content Code ICU F1) for 16–17s. |
| Australia | min 16 | Social Media Minimum Age Act, in force December 2025. |
| Indonesia | min 16 | Under-16 restriction from March 2026. |
| Malaysia | min 16 | Under-16 rule during 2026. |
| France | min 15 | Under-15 law passed July 2026; check the Constitutional Council ruling. |
| Greece | min 15 | Under-15 ban planned from 1 January 2027. |
| Brazil | parent to join under 16 | ECA Digital (in force March 2026): under-16 accounts linked to a guardian. |
| India | parent to join under 18, **Phixr-account consent only**, **no tracking** | DPDP Act (from 13 May 2027): verifiable consent of an identifiable adult (Rule 10) — Phixr uses the parent's own account; the email route stays off until a government token (e.g. DigiLocker) or an age check is added. Section 9(3): no tracking or behavioural monitoring of children. **Lawyer to confirm** that the parent's Phixr account (self-declared date of birth) is enough, and that interests the teen picks themselves are allowed. |
| US – Florida | min 14; parent to join under 16 | HB 3: no accounts under 14, parental consent 14–15 (enforceable). |
| US – Georgia | parent to join under 16 | SB 351 (court status unclear). |
| US – Tennessee | parent to join under 18 | HB 1891 (in effect; challenge ongoing). |
| US – Mississippi | parent to join under 18 | HB 1126 (enforceable). |
| US – Nebraska | parent to join under 18 | LB 383 from July 2026 (partly blocked). |
| **Everywhere else** (e.g. Thailand) | Phixr standard only, min 13 | No specific law found. |

No country has `parent_public_below` set yet: the UK no longer has under-16 accounts, and no other
country found requires it. The parent-approval feature stays ready for when one does.

## Watch list (not set)

- **EU (all members):** Digital Services Act Article 28 guidelines (July 2025) — private by
  default (already Phixr standard), autoplay and push notifications off for minors, age assurance
  for high-risk services. The Commission's EU KIDS Act proposal (September 2026) would add under-15
  restrictions. Spain (under-16), Denmark and Norway (under-15) have proposals.
- **US:** Utah, Louisiana and Arkansas laws are blocked by courts; Texas unclear. Recheck.
- **UK from Spring 2027:** for 16–17s, a midnight–6am curfew with notifications off, and
  personalised feeds and autoplay off by default; stronger age checks (Ofcom to set the options).
- **Age checks** (Australia, Malaysia, the UK from 2027): a typed date of birth isn't enough there.
  Planned: a provider's face age estimate at sign-up where needed — not ID for everyone.

## Next to build

1. ~~Parent-consent sign-up~~ — built (`20261202140000_parent_consent_signup`).
2. ~~Overnight notification hold for all teens~~ — built (`20261202150000_teen_overnight_hold`).
3. Age checks for the countries that need them; a verified parent route for India (DigiLocker
   token or a provider's age check) to turn its email route back on.

## Testing other countries from the UK

From the UK every account also gets the UK's rules (the connection counts). Two ways round it:

- **Test accounts (recommended):** staff add a test account to `public.test_accounts`; for those,
  only the home country counts, never the connection. Set the account's home country to the one
  being tested. Only staff can add rows (no app access), and it must only hold the team's own test
  accounts.
- **A VPN on the phone**, for the few things that happen before an account exists (sign-up ages,
  the waiting-for-parent start): set it to the country being tested and keep it on.

## Location and UK law (3 December 2026, for the lawyer to confirm)

- **Ofcom Illegal Content Code ICU F1.6** (services at high risk of grooming, or large and at
  medium risk): where a service has *automated* location display, the **default** must keep a child
  user's location information "not visible to other users". "Location information" is defined as a
  device's position from its own data (GPS, Wi-Fi). ICU F2.2: a child may change a default only after
  being told the risks.
- **ICO Children's Code standard 10**: geolocation off by default; options that make a child's
  location visible to others go back to off at the end of each session; an obvious sign when it's on.
- **How Phixr meets them**: a teen's post has no location unless they add one for that post; they
  search by name (the device's and photo's position are never used); a warning says who will see it
  before it's added; each new post starts with none. Adults never see teens' posts on place pages,
  the map or Local (`teen_posts_in_adult_deck` = 0).

