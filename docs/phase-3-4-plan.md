# ShowingStory — Phases 3 and 4: MVP scope and delivery plan

Status: approved to build ("Let's start the build", 2026-11-26) · Phase owner: delivery-planner

Open Phase 2 decisions taken at their recommended defaults, and reversible:
Q-A SeaweedFS in Toronto · Q-B Google Routes · Q-C CPU faster-whisper · Q-D 24-month retention.

## 1. MVP vs later

| Area | MVP | Later |
|---|---|---|
| Stories and invites | Realtor creates a story, invites 2+ buyers by email, buyers accept with recorded consent | Co-realtor on a story, brokerage admin view |
| Buyer profile | Max price, areas (text + presets), house types, must-haves (rule presets + free text), good-to-haves with per-buyer weights | Drawn map areas |
| Listing import | Paste-and-parse, URL parsing (no fetching), manual entry; duplicate detection | DDF National Pool and PropTx VOW adapters switched on |
| Shortlist | Want/maybe/pass per buyer; automatic flags for over-price and failed must-haves | — |
| Showings | Realtor marks booked with a time slot; suggested day order | Calendar import |
| Capture | Offline per-buyer checklist, 4-step ratings, comments, room-tagged photos, voice notes | On-device transcription |
| Transcription | Server-side faster-whisper, asynchronous | GPU pool |
| Dashboard | Monthly cost and LTT/MLTT; schools, hazards and orientation from GTA open data; drive times | Catchment polygons where boards publish them |
| Ranking | Hard filters, per-buyer and combined scores, disagreement flags, day recap | Trend over weeks |
| Export | CSV and XLSX; PDF recap | Branded PDF per brokerage |
| Billing | Stripe monthly subscription on the web | Brokerage plans |
| Privacy | Consent, data export, erasure | Self-serve retention settings |

## 2. Build order (increments)

1. **Core domain library** (pure TypeScript, unit-tested): LTT/MLTT, ranking, listing parsers, orientation maths, showing order, sync outbox.
2. **API foundation**: Postgres schema and migrations, idempotency middleware, auth, stories, invitations and consent, listings, votes, showings, sync push/pull, ranking, CSV export. Integration tests run against real PostgreSQL + PostGIS.
3. **Mobile app**: Expo shell, local SQLite, outbox wired to the sync API, capture screen.
4. **Workers**: insights, transcription, recap, exports, notifications.
5. **Infra**: Terraform and Helm for the staging cluster only; production comes after staging is validated.

## 3. Epics, stories and acceptance criteria

### E1 Stories and membership
- **S1.1 Create story.** *Given* a realtor with an active subscription, *when* they create a story with a title and max price, *then* it appears on their dashboard with them as the only member. A repeat with the same `Idempotency-Key` returns the same story.
- **S1.2 Invite buyers.** Inviting the same email twice returns the same invitation. Invitations expire after 14 days.
- **S1.3 Accept with consent.** A buyer cannot read story data until they have accepted the consent text, which names ShowingStory as the third party (TRESA Code of Ethics s.12). The consent version and hash are stored.

### E2 Buyer profile and criteria
- **S2.1** Buyers add must-haves from presets (beds ≥ n, baths ≥ n, garage, house type…) or free text. Free-text items count as *unverified* until captured.
- **S2.2** Each buyer sets their own weight 0–5 for each good-to-have; partners can't see each other's weights until both have set them.

### E3 Listing import
- **S3.1 Paste.** Pasting a typical MLS client-report text extracts MLS #, address, price, beds, baths, taxes and maintenance fee. Remarks and photo URLs are discarded. The realtor sees a preview before sharing.
- **S3.2 URL.** A realtor.ca or brokerage URL yields the MLS # and address where present, without any request to that site.
- **S3.3 Duplicates.** Sharing the same MLS # (or address) in the same story returns the existing listing with `duplicate: true`.
- **S3.4 Withdraw/correct.** Edits and withdrawals reach buyers on their next sync (RECO Bulletin 5.3).

### E4 Shortlist and flags
- **S4.1** Each buyer votes want/maybe/pass. Listings over max price or failing an evaluable must-have show a red flag naming the reason.

### E5 Showings and day route
- **S5.1** The realtor marks a listing booked with a start and end time.
- **S5.2** The day view orders showings by start time and warns when the drive time between two showings is longer than the gap between them.

### E6 Capture (offline)
- **S6.1** In airplane mode a buyer can rate every criterion, comment, add photos with a room tag and record a voice note. Everything appears on the server within 10 s of reconnecting, and nothing is duplicated even if the app is killed mid-sync.
- **S6.2** One house with 5 must-haves and 8 good-to-haves can be captured in under 60 s by a test user.

### E7 Ranking and recap
- **S7.1** Homes failing a hard filter appear in a separate "failed" group with the reason.
- **S7.2** Each buyer's score, the combined score and disagreement flags appear for every home viewed.
- **S7.3** The day recap lists each showing with both buyers' summaries and the updated ranking for any date range.

### E8 Listing dashboard
- **S8.1** The monthly cost shows tax, utilities and condo fee. The one-off LTT plus Toronto MLTT inside Toronto, with a first-time-buyer toggle, matches the official worked examples.
- **S8.2** Facing direction is shown from the house outward, with a confidence level and a manual override.
- **S8.3** Nearby hazards each cite their dataset and date. Areas with no data show "no data", never "none".

### E9 Export and privacy
- **S9.1** CSV/XLSX export of every capture; PDF recap.
- **S9.2** A buyer can download all their data and request erasure. Erasure removes their captures, media and transcripts and keeps a minimal audit record.

### E10 Billing
- **S10.1** The realtor subscribes on the web via Stripe Checkout. A Stripe webhook delivered twice changes the subscription once.
