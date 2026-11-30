# Business approval plan

30 November 2026. Saj approved the approach. Stage 1 is built; nothing after it is.

## Rules

1. A claim gives a business nothing public until it is approved.
2. Owning one branch never proves another, except through an approved company.
3. Evidence proves *control of this place*. Public registers only show that a business exists.
4. Every approval records how, when and by whom, and can be withdrawn.

## Stage 1: Close the gaps (no new screens)

Found 30 November 2026; the first two were tested against the live database and rolled back.

| Gap | Fix |
|---|---|
| `claim_place` saves the caller's name, address and position, so any business account can rename or move a place no verified business owns | Look the place up at Google/Apple on the server; never update a place from the app's values |
| A business can claim made-up places, without limit (30 in the test) | The same lookup, plus a limit on pending claims |
| BUSINESS badge and orange pin appear for unapproved claims: `get_map_pins`, `get_map_pins_in_view`, `get_post_places`, `search_posts_local`, `app/place.tsx` | Require `verified` in all five |
| `tg_posts_business_venue` tags posts at an unapproved place | Require `verified` |
| `search_posts_local` places a business's untagged posts at an unapproved place's location | Require `verified` |
| The portal can sell a sponsored search slot on an unapproved claim (`addSponsored` in fame-admin) | Require `verified`, and stop the slot if approval is withdrawn |

Done when the same test is refused, an unapproved claim shows nothing on the map, place page or posts,
and Aunty Ji's still shows as a business.

Older app versions call `claim_place` directly with their own values, so the server must stay safe for them.

## Stage 2: Claim record and portal review

- Claim states: pending, more information needed, approved, rejected, withdrawn, disputed. Today: approved or not.
- Evidence table, private: method, files, result, reviewer, reason. The current `verification_method` becomes a summary.
- Portal: a queue with the place, the account, other claims on it, and approve / ask / reject with a reason.
- App: the business sees the state, the reason and what to do next; a notification on each change.
- "Report this business" and a dispute route. A verified owner is told when someone else tries to claim their place.
- Re-check when a business changes its name, or the place's details change.

## Stage 3: Live video

- Recorded in the app only; no gallery. One take, up to 2 minutes, 720p.
- A code from the server appears as the recording starts and must be spoken or shown on paper; it expires in minutes.
- Location is checked at the start and end against the place. It supports the video; it can be faked, so never approves alone.
- Shots: street sign or neighbours, shop sign and entrance, something only staff can do.
- Ask people not to film customers, cards, or ID. Private storage, reviewers only.
- Deleted 30 days after the decision (90 if disputed). Needs a privacy policy line before launch.
- Needs checking: whether the camera can overlay a code and whether this fits an update or needs a new build.

## Stage 4: Verify with Google

- Waits until Phixr can apply: someone with a qualifying profile applies for Business Profile API access. Needs a verified profile, active 60+ days, with a website.
- Owner signs in with Google; the server asks which places they control and whether each is in good standing.
- Approve only when the Google place is the claimed place. Places claimed through Apple have a different id, so match by
  name and position and send uncertain ones to review.
- Keep the result, not the Google tokens, once checked. Re-checking later means asking the owner to sign in again.
- To confirm during the build: the place id Google returns for each location, and what a manager (not owner) sees.

## Stage 5: Other proof

- Email at the business's own domain. The domain must come from the place's listing or an official site, not the applicant.
- Phone code to the listed number, or a posted code. Both need a paid provider.
- Documents by hand: lease, utility bill, licence.
- Companies House and the food hygiene register as supporting checks.

## Stage 6: Companies and branches

- A company record above business accounts. Places belong to the company; people get access per place.
- Company approval: domain email, plus a person checking the website and company number.
- Branch list upload. Branches on the official website are approved; the rest wait.
- Head office invites branch managers (extends the existing team roles, which cover a whole account, not a place).
- Franchises: the branch's own company manages it, approved by head office.
- A post by an account with several places must ask which one. Today automatic tagging works only with exactly one.

Build when a real chain wants to join.

| Branches | Proof |
|---|---|
| 1 | Google, live video, or another method |
| 2 to 9 | The same, for each branch |
| 10 or more | Company approval and branch list, then spot checks |

## Agreed journey (mock-ups approved by Saj, 30 November 2026)

The company and each of its places are approved separately. This brings company approval forward from stage 6.

1. Personal or Business, asked at sign-up; existing accounts choose in Settings.
2. Company: name people know, registered name, type, website, company number (optional; sole traders need stronger proof).
3. How it works, any mix: office, customers visit, goes to customers, works online.
4. Find a place by name or postcode. A result asks "Is this your business?" first.
5. "Add my place" for unlisted or new branches: address, draggable pin, office / open to public / opening soon.
   Private until approved. Homes: no address, no pin. Needs live video or a document as well as the company email.
6. Your places: many per account, each with its own status.
7. Areas covered: on the profile, never pins. Posts by a business that goes to customers are never tagged automatically.
8. Proof for the company once, then each place; one Submit. Claims start at Submit.
9. Progress for the company and each place, with what to fix.

Also needed:
- An approved place shows a plain pin even with no posts (today the map only shows places with posts).
- The photo picker must also search places approved on Phixr (today Google or Apple only).
- Portal: warn when a similar place is nearby; join an added place to its Google or Apple listing later.
- Care companies: the CQC register as a supporting check.

Build order: screens 1, 2, 3, 7, 9 with the portal review page; then 4 to 6; then 8 (documents and email, then live video).
The portal page is live. Screens 1, 2, 3, 7 and 9 are built, with messages to the Phixr team kept on the application.
Screens 4 to 6 are built too: find, "Add my place", your places, plain pins, the photo picker, and the portal's similar-place list.
Screen 8 is built: photos of documents and in-app live video, kept privately and deleted 30 days after the decision (90 if
disputed). So are people's tick requests, name-change reviews, joining an added place to its listing, the CQC number and
the data export. Left: Verify with Google (needs a qualifying profile first), codes sent to a company email, company
records for chains of 10 or more, and reporting a business.

## Verified tick

Orange tick for approved companies and verified people (Saj, 30 November 2026). Built, with requests from the app. On the profile cover it sits
on a white disc. Tapping it says which it is: a company Phixr checked, or a person Phixr checked. It isn't a rating.

- Company: on when the company is approved; off if approval is withdrawn or the account goes back to personal.
- Person: 18 and over. Anyone can apply; moderators review and decide, and at first it's for well-known people.
  `profiles.verified` already exists and staff set it by hand in the portal. It shows as the orange tick; nobody has it yet.
- Person's proof: a live selfie video in the app, saying 5 random numbers shown on screen. The video shows a live person;
  a moderator compares it with public photos, an official website or a known account. Same storage and deletion as business
  videos (proposed).
- Name changes: allowed, and the tick stays. Each change goes to moderators to review. If they disagree, the person or
  company is told and has 3 days to respond before the tick is removed. Clear impersonation: moderators can
  remove the tick at once (Saj, 30 November 2026); the account can appeal (proposed).
- The portal records why someone was verified, as well as who and when.
- Keep the company and person checks as separate records behind the one tick.

## Decisions (Saj, 30 November 2026)

1. Aunty Ji's has no qualifying Google profile and website, so live video comes before Google.
2. 10 or more branches for company approval.
3. Videos are reviewed in the admin portal by moderators.
4. At most 3 claims waiting for approval per business (platform setting `max_pending_claims`).
5. Videos kept 30 days after the decision, 90 if disputed. 720p is enough.
6. Businesses get a decision within 2 working days.
7. "Message the Phixr team" goes to the portal's moderator section; anyone with moderator access replies when they can.
8. Name changes: 3 days to respond before a tick is removed; clear impersonation is removed at once.
