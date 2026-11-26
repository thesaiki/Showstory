# ShowingStory — Phase 1: Discovery

Status: **draft for approval** · Date: 2026-11-26 · Phase owner: discovery-analyst

Nothing in this document is a design decision yet. It records what we think is true, what
the sources say, and what could sink the product if we guess wrong. Phase 2 starts only
after sign-off.

Confidence tags used throughout:

- **[V]** verified against a primary source (regulator, statute, data owner)
- **[P]** partly verified: secondary source, or a primary source that may be out of date
- **[U]** unverified: an assumption we still need to test

---

## 1. Environment fingerprint

| Item | Current state |
|---|---|
| Repository | `thesaiki/showstory`, greenfield. One commit with a placeholder README. No code, CI or infra. |
| Target cloud | Akamai Cloud (Linode), Toronto region `ca-central`, listed as full availability on Akamai's [availability page](https://www.akamai.com/why-akamai/global-infrastructure/availability) **[P]** (page last updated Jan 2025) |
| GPU in Toronto | RTX PRO 6000 Blackwell is listed for Toronto as *limited availability*; RTX 4000 Ada is not listed for Toronto ([GPU Linodes docs](https://techdocs.akamai.com/cloud-computing/docs/gpu-compute-instances)) **[P]**. This matters for self-hosted Whisper. |
| Object Storage in Toronto | Not confirmed by search **[U]**. Must check the live region list via `linode-cli regions list` / `linode-cli object-storage clusters-list` before Phase 2 commits to it. |
| Environments | None. Staging and production both need to be created. |
| Mobile toolchain | Expo / React Native assumed. iOS builds need macOS (EAS Build in the cloud covers this). |

## 2. Problem brief

**Who hurts.** Buyer couples in Ontario see 10–30 homes over a few weeks. By the fifth
house they can't remember which one had the damp basement, and the two partners
remember the same house differently. Their realtor gets this feedback in scattered texts
and voice memos, if at all.

**What exists.** Supra Home Tour does the capture part well enough, but only for agents
with a Supra eKEY Professional subscription, and buyers need an invitation from a Supra
agent ([App Store listing](https://apps.apple.com/us/app/id1432936113),
[Supra setup guide](https://www.suprasystems.com/media/HomeTour-Rev0.4_tcm1105-186878.pdf)) **[V]**.
Supra's own pages say features depend on the local board
([Honeywell Supra](https://buildings.honeywell.com/ca/fr/brands/our-brands/supra-systems/what-we-do)) **[V]**.
The App Store rating is 1.9/5 from 15 reviews **[V]**. I could not confirm that it is iOS-only in
Canada **[U]**, and I could not find any product called HouseStory **[U]**. Searching turned
up similar US apps instead: TrueTours, Toured, About Time Tours and Ruuster
([TrueTours](https://apps.apple.com/us/app/id6760214131),
[About Time Tours](https://apps.apple.com/us/app/id1499416456)). None of them is Canadian
or covers Ontario school boards, land transfer tax or orientation.

**What we're building.** A shared notebook for each buyer household, run by the realtor.
Think of it as a group trip planner rather than a listing site: the realtor brings the
houses, the buyers bring their opinions, and the app keeps score.

**Success at MVP.** One Ontario realtor runs a real buyer story end to end: buyers
set up their profile, the realtor shares 10 or more homes, the buyers capture each showing in
under 60 seconds in a basement with no signal, and the day recap and ranking come out
correct.

### 5 Whys: why do buyers lose track of homes?

1. *Why do buyers regret or second-guess choices?* They can't compare homes they saw days apart.
2. *Why can't they compare?* Notes are scattered across phones, partners and the realtor's memory.
3. *Why are they scattered?* Capture during a 20-minute showing is awkward, and nobody owns the record.
4. *Why does nobody own it?* Existing tools either belong to a lockbox ecosystem (Supra) or target the US market.
5. *Why does that matter?* The realtor is the one person who sees every showing, yet has no neutral tool that works with any lockbox, on both platforms, with Canadian context.

**Root cause:** there is no realtor-owned, ecosystem-neutral shared record of the search.
That is the gap the app fills, and it also explains why the realtor is the one who pays.

---

## 3. Research findings on the open questions

### Q1. Legal ways to get Ontario listing data

The short version: **every licensed feed is tied to a brokerage agreement and limits where
the content can be displayed.** None of them lets us scrape realtor.ca or a brokerage site.

Analogy: a listing feed is like a cable TV licence. The board sells you the right to show the
channel in one named venue. Recording it and replaying it somewhere else is a different
right, and you don't have it.

| Route | What it allows | Fit for us | Source |
|---|---|---|---|
| **CREA DDF®, Member Website feed** | Only the realtor's own and their brokerage's listings | Poor: buyers mostly look at other brokerages' listings | [DDF Policy & Rules (Feb 2024)](https://www.crea.ca/files/technology/english/DDFR-Policy-and-Rules-February-2024-ENG.pdf) **[V]** |
| **CREA DDF®, National Shared Pool** | Listings from all participating members, shown on a member's website | Possible. The rules define "Website" to include mobile apps. We would become a Technology Provider ($1,500 onboarding fee plus per-feed fees), and each realtor opts in. Content may be used only for display on that member's site, with no reuse elsewhere and no AI training. | [CREA technology providers](https://www.realtor.ca/ddf/technology-providers), [DDF terms change notice](https://cloud.info.realtor.ca/DDF_Change_in_terms_and_conditions) **[V]** |
| **PropTx / TRREB IDX** | Public display of board listings on the member's site | Possible but heavy. Each member and broker of record signs, and PropTx validates the vendor's use case. | [TRREB IDX Datafeed](https://oas.trreb.ca/oas/common/IDX_Data_Feed.jsp) **[V]**, [Repliers vendor guide](https://help.repliers.com/en/article/how-to-apply-as-a-vendor-for-the-first-time-with-proptx-trreb-198ifej/) **[P]** |
| **PropTx / TRREB VOW** | Password-protected display to registered clients; includes sold data | **Best conceptual fit**, because a VOW is a logged-in portal for the brokerage's own clients, which is what a buyer story is. Brokerage signs; RESO Web API. | [TRREB VOW Datafeed](https://oas.trreb.ca/oas/common/VOW_Data_Feed.jsp), [VOW agreement (2014)](https://oas.trreb.ca/oas/common/pdfs/TREB_VOW_Datafeed_Agreement_Sept_2014.pdf) **[P]**, since the 2014 text may be outdated |
| **PropTx Data License Agreement** | A member's or firm's own listings to a third party | Too narrow for buyer-side use | [PropTx Data Syndication (Oct 2024)](https://lstar.ca/sites/default/files/pdfs/PropTx-PDFs/PropTx-Data-Syndication_2024-Oct.pdf) **[P]** |
| **Realtor enters facts by hand** | Address, price, beds/baths, taxes, condo fee, typed in by our customer | No feed licence needed if we store **facts and our own computed data**, not the listing's photos or remarks | Inference, needs legal review **[U]** |

**Can a realtor-shared listing appear in a third-party app?** Yes, but only through a
licensed feed and only where that licence names the app as the display venue. Two
precedents back up the caution:

- The Competition Tribunal (2016), upheld by the Federal Court of Appeal (2017), forced TREB to
  include sold data in VOW feeds, but RECO notes the ruling covers password-protected VOWs
  only, not advertising
  ([Competition Bureau backgrounder](https://www.canada.ca/en/competition-bureau/news/2018/08/backgrounder-abuse-of-dominance-by-the-toronto-real-estate-board.html),
  [FCA decision](https://decisions.fca-caf.gc.ca/fca-caf/decisions/en/301595/1/document.do),
  [RECO summary](https://www.reco.on.ca/news/supreme-court-declines-to-hear-trebs-appeal-against-the-competition-bureau/)) **[V]**.
- Listing photos and remarks are copyright works. Copying them from a pasted URL is the
  riskiest thing the brief currently asks for **[U, needs a lawyer]**.

**Recommendation for Phase 2/3:** at MVP, "paste an MLS number or URL" stores the link and
MLS number as a **reference only** and opens it in the device browser. The realtor
types in the handful of facts we need (or we prefill price and address from an
address lookup), and we compute the dashboard from open data. Feeds (VOW first, DDF
National Shared Pool second) come later, once a brokerage partner sponsors the
agreement.

### Q2. RECO rules affecting a realtor-paid client app

Ontario real estate is now governed by TRESA, in force since 1 December 2023
([RECO TRESA FAQ](https://reco.on.ca/agents-and-brokerages/tresa-explained/tresa-faqs)) **[V]**.
I found no rule that bars a realtor from paying for a client-facing app. The rules that
*shape* the product are:

| Rule | What it means for the app | Source |
|---|---|---|
| Code of Ethics s.12: no disclosure of a client's confidential information to a third party without **written consent** | Buyer preferences, budgets and notes are confidential client information, and we are a third party. We need explicit, recorded consent at buyer onboarding that names us and the purpose. | [O. Reg. 365/22](https://www.ontario.ca/laws/regulation/220365), [RECO Bulletin 2.5](https://www.reco.on.ca/getmedia/5b0b3c48-5e5d-433d-bc7e-a6b65508fa2d/RECO-Bulletin-2-5-Confidentiality.pdf) **[V]** |
| Confidentiality continues after the relationship ends | Deletion and archive flows must not leak data back into the realtor's other stories. | RECO Bulletin 2.5 **[V]** |
| Bulletin 5.3: a third-party operator must process change requests promptly; outsourcing does not remove the registrant's duty of accuracy | Realtors must be able to edit or withdraw a shared listing at once, and the change must reach buyers' devices on next sync. | [RECO Bulletin 5.3](https://www.reco.on.ca/getmedia/398b2b0c-2c20-4bec-a8d9-d88fc9e03d18/RECO-Bulletin-5-3-Advertising-online.pdf) **[V]** |
| Bulletin 5.4: sold-property ads must not identify a party without written consent | The shareable PDF recap must stay private to the story. Watermark it and don't make it a public marketing asset. | [RECO Bulletin 5.4](https://reco.on.ca/getmedia/6692b12e-3dc2-4040-b45e-0caac5666064/RECO-Bulletin-5-4-Advertising-sold-properties.pdf) **[V]** |
| Brokerage is the regulated entity; broker of record approves data agreements | Sales motion: individual realtors subscribe, but feeds and any data-processing agreement go through the brokerage. | [TRREB VOW page](https://oas.trreb.ca/oas/common/VOW_Data_Feed.jsp) **[V]** |

Still open: whether RECO treats a listing shown inside a private client app as
"advertising" under TRESA's advertising rules **[U]**. Ask RECO directly, or get a brokerage
compliance officer's view, before feeds go live.

### Q3. Data sources for schools, flood zones and hydro corridors

| Need | Best source found | Licence / caveat |
|---|---|---|
| School locations, board and type (public / Catholic, English / French) | [Ontario public school contact information](https://data.ontario.ca/dataset/ontario-public-school-contact-information) (Apr 2026 release, no coordinates in the snippet), [Public School Education Capital Information](https://data.ontario.ca/en/dataset/public-school-education-capital-information) (addresses, validated Oct 2025) | Open Government Licence – Ontario. We geocode addresses ourselves. **[V]** |
| Board boundaries | [Board service area](https://data.ontario.ca/dataset/board-service-area) (validated 2017), Scholars Geoportal layer (2015–16) | Dated. Good enough for "which board", not for catchments. **[P]** |
| **Catchment / designated school and French immersion** | Per board only, e.g. the TDSB address lookup and [French program locator](https://www.tdsb.on.ca/Elementary-School/School-Choices/French-Programs/Locations-Maps). No open catchment polygons found. | **Gap.** MVP shows "nearest schools by board" with a link to the board's own lookup, never "your school is X". Catchments change by board policy. **[V]** |
| Flood hazard | No single provincial layer. Each conservation authority publishes its own; aggregated in part via the Conservation Ontario open data hub. O. Reg. 41/24 text overrides the maps. | Licences vary by authority, and some require a data-share agreement (e.g. Maitland Valley). ([Ontario flood mapping](https://ontario.ca/page/flood-hazard-identification-and-mapping), [O. Reg. 41/24](https://www.ontario.ca/laws/regulation/240041)) **[V]** |
| Hydro corridors | [Ontario Utility Line dataset](https://data.ontario.ca/dataset/utility-line) (hydro lines, including "unknown transmission") | OGL-Ontario. Doesn't cleanly separate high-voltage from distribution. Supplement with OSM `power=line`. **[P]** |
| Rail, highways, busy roads | OpenStreetMap (ODbL), Ontario Road Network | Attribution and share-alike apply to derived databases. **[P]** |
| Building footprints (for orientation) | [StatCan Open Database of Buildings v3.0](https://www.statcan.gc.ca/eng/open-building-data/open-database) (Apr 2025, 14.4 M buildings) | Open Government Licence – Canada. Coverage depends on which municipalities contributed. **[V]** |
| Parcel boundaries | Teranet / municipal datasets, not open province-wide | **Gap.** **[U]** |

---

## 4. Assumptions to confirm with you

| # | Assumption | Default if you don't object |
|---|---|---|
| A1 | MVP stores listing *facts* entered by the realtor, plus a link; no feed, no scraping | Yes |
| A2 | Launch area is the GTA + Hamilton + Ottawa, where flood and school data is best | GTA only for the pilot |
| A3 | A "story" has 1 realtor and 2–6 buyers; buyers don't pay and need no realtor approval to add a photo | Yes |
| A4 | English first, French UI before any Quebec or New Brunswick launch | Yes |
| A5 | Realtor subscription only, billed through the web (Stripe), not in-app purchase, since the buyer app is free and the realtor pays as a business. Apple's rules on this must be checked in Phase 2. | Yes, flagged |
| A6 | Orientation is computed (footprint → nearest road frontage → bearing from house outward) and shown with a confidence level; the buyer or realtor can override it. Driveway direction is user-confirmed at MVP. | Yes |
| A7 | Monthly cost estimate uses list price × municipal residential tax rate unless the realtor enters the actual tax figure | Yes |
| A8 | One pilot realtor is available for weekly feedback | Need a name |

## 5. Risk register

| ID | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | Copying listing photos or remarks from pasted URLs breaches copyright or board rules | High if built | High | A1: link plus facts only; legal review before any import |
| R2 | Feed access takes months and depends on a brokerage sponsor | High | Medium | Not on the MVP path; start the PropTx conversation in parallel |
| R3 | Buyer data shared without the written consent RECO requires | Medium | High | Consent screen at invite acceptance, stored with version and timestamp; DPA template for brokerages |
| R4 | School data implies the wrong designated school | Medium | High (buyer decisions) | Label as "nearest", link to the board lookup, never claim catchment |
| R5 | Flood data patchy or licence-restricted in some conservation authorities | High | Medium | Coverage map per authority; show "no data" rather than "no risk" |
| R6 | Orientation is wrong where footprints are missing or corner lots | Medium | Medium | Confidence score plus manual override; test on 50 known houses |
| R7 | Toronto Object Storage or GPU not available, so data residency breaks | Medium | High | Verify with linode-cli before Phase 2 sign-off; CPU Whisper (faster-whisper) as fallback |
| R8 | Rush-hour drive times get expensive at scale (traffic-aware routing is a paid tier) | Medium | Medium | Cache per listing × destination × time band; compute once at share time. Google's per-SKU free caps since March 2025: [pricing](https://developers.google.com/maps/billing-and-pricing/march-2025) |
| R9 | Offline sync conflicts on shared fields (ratings, notes) | Medium | High | Per-buyer ownership of capture data, so most writes never conflict; idempotency key per offline write (Phase 2) |
| R10 | Federal privacy law changes mid-build: Bill C-27 died in Jan 2025; Bill C-36 (PPCDA), introduced June 2026, would add cross-border transfer risk assessments | Medium | Medium | Keep all personal data in `ca-central`; choose STT and maps vendors that process in Canada or minimise what we send ([Osler guide to C-36](https://www.osler.com/wp-content/uploads/2026/07/Guide-to-the-PPCDA-Bill-C-36.pdf), [IAPP](https://iapp.org/news/a/what-2026-may-bring-for-canadas-privacy-reform-efforts)) **[P]**, so check LEGISinfo for the bill's stage |
| R11 | Toronto MLTT changed on 1 April 2026 with new graduated brackets for high-value homes | Certain | Low if designed for | Rate tables as dated, versioned config per jurisdiction, never hard-coded ([City of Toronto MLTT](https://www.toronto.ca/services-payments/property-taxes-utilities/municipal-land-transfer-tax-mltt/municipal-land-transfer-tax-mltt-rates-and-fees)) **[P]**, since the new brackets must be read off the City page |
| R12 | Apple review rejects a free buyer app tied to an externally paid realtor account | Low | Medium | Check App Store Review Guideline 3.1.3 in Phase 2 |

## 6. Things Phase 2 must design for (carried forward)

- **Pluggable jurisdiction module:** LTT and MLTT tables, school-board data, flood sources, tax rates. Ontario first, US later.
- **Idempotency keys** on every state-changing API, queue consumer, job and offline write. You asked for them on all of these, and Phase 2 will specify the key, its store, its TTL and the duplicate behaviour for each.
- **Consent and deletion** as first-class features (PIPEDA plus TRESA s.12), not settings buried in a menu.
- **Staging first:** separate `ca-central` staging environment before any production resource.

## 7. Decisions (recorded 2026-11-26)

| # | Decision | Effect |
|---|---|---|
| D1 | **Listing import is in the MVP.** | Delivered as import of *listing facts* (paste-and-parse, URL parsing, manual), with licensed feed adapters built but switched off until an agreement exists. No scraping, and no copying of photos or remarks. See Phase 2 §4. |
| D2 | **GTA only** for the pilot | Data loaders target Toronto, Peel, York, Durham and Halton, and the TRCA, CVC, LSRCA, CLOCA and Conservation Halton flood layers. |
| D3 | **No legal budget** | R1 and the RECO advertising question stay open. The design keeps to the lowest-risk reading. |
| D4 | Read-only Linode checks approved | Done through the public API (no token). See the R7 update below. |

**R7 update (verified 2026-11-26 against `GET https://api.linode.com/v4/regions`):**
`ca-central` (Toronto) lists Linodes, GPU Linodes, Kubernetes, Managed Databases, Block Storage
(with encryption), NodeBalancers, Cloud Firewall, VLANs and Backups. **It does not list
Object Storage.** Object Storage is offered in 13 regions, none of them in Canada (the nearest
are `us-ord` Chicago and `us-sea` Seattle). Phase 2 handles this.

## 8. Original questions to close Phase 1

1. Accept A1 (no listing import at MVP)?
2. Pilot geography (A2) and a pilot realtor (A8)?
3. Budget for a one-hour review by a real estate or IP lawyer on R1 and the open RECO advertising question?
4. OK to run `linode-cli` region checks (read-only) once credentials exist, to close R7?
