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
- Teens and adults can't message each other.
- No exact place (venue) on teen posts.

Not built yet, also meant for everywhere: holding teens' notifications overnight (10pm–7am).

## The switches

| Switch | What it does |
|---|---|
| `min_age` | Youngest age that can join (13 minimum). |
| `teen_follow_invite_only` | Adults can't ask to follow a teen; the teen invites them. |
| `teen_no_suggestions` | No people suggestions to or of teens at all (teen to teen too). |
| `teen_dm_friends_only` | Only people a teen follows and who follow them back can start a chat with them. |
| `teen_no_location` | No area on teen posts. |
| `teen_public_teens_only` | A public teen is public to under-18s only; adults who aren't accepted followers see name and photo; share links refuse. |
| `parent_public_below` | Under this age, going public needs a parent (by Phixr account or email). |
| `parent_join_below` | Under this age, joining needs a parent. **Phixr has no parent-consent sign-up yet, so sign-up is closed below this age until it does.** |

## Values set now

| Where | Values | Why (to confirm) |
|---|---|---|
| **United Kingdom** | min 16; all five teen switches on | Under-16 social media ban: regulations due by end of 2026, in force Spring 2027 ([GOV.UK](https://www.gov.uk/government/publications/fact-sheet-new-rules-to-protect-children-online/fact-sheet-new-rules-to-protect-children-online)). Phixr launches after, so follows it now. Ofcom safety defaults for child users (Illegal Content Code ICU F1) for 16–17s. |
| Australia | min 16 | Social Media Minimum Age Act, in force December 2025. |
| Indonesia | min 16 | Under-16 restriction from March 2026. |
| Malaysia | min 16 | Under-16 rule during 2026. |
| France | min 15 | Under-15 law passed July 2026; check the Constitutional Council ruling. |
| Greece | min 15 | Under-15 ban planned from 1 January 2027. |
| Brazil | parent to join under 16 | ECA Digital (in force March 2026): under-16 accounts linked to a guardian. |
| India | parent to join under 18 | DPDP Act: verifiable parental consent for under-18s (rules phasing in to 2027). |
| US – Florida | parent to join under 16 | HB 3: no accounts under 14, parental consent 14–15 (enforceable). |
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

1. Parent-consent sign-up (reusing parent approval), so Brazil, India, Florida, Georgia,
   Tennessee, Mississippi and Nebraska can open to teens with a parent's OK.
2. Overnight notification hold for all teens.
3. Age checks for the countries that need them.
