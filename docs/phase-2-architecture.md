# ShowingStory — Phase 2: Architecture

Status: **draft for approval** · Date: 2026-11-26 · Phase owner: solutions-architect
Inputs: [Phase 1 discovery](./phase-1-discovery.md), decisions D1–D4.

Tags: **[V]** verified against a primary source · **[P]** partly verified · **[U]** assumption to test.

---

## 1. Shape of the system in one paragraph

One TypeScript codebase, three moving parts. The **mobile app** (Expo) keeps a full copy
of each story the user belongs to in on-device SQLite, so capture never waits for the
network. The **API** (a modular monolith on LKE in Toronto) owns the truth in
PostgreSQL + PostGIS. **Workers** pull jobs from a Postgres-backed queue to compute listing
insights, transcribe voice notes, build recaps and render exports. There is no separate
message broker, cache cluster or microservice split at MVP; the queue and idempotency
records live in the same database, so a job and the record of having done it commit
together.

Analogy for the sync model: every buyer carries their own paper notebook. They write in it
all day without asking anyone's permission. In the evening they hand the new pages to the
realtor's office, which files each page once, even if it gets handed over twice. Shared
pages (the household's must-have list, the listings) can be edited by only a few people,
so clashes are rare and easy to settle.

```mermaid
flowchart LR
  subgraph Device["Buyer / realtor device"]
    UI[Expo app\nphone + tablet layouts]
    DB[(SQLite\nlocal copy)]
    OB[[Outbox\nmutation_id per write]]
    FS[(Photo / audio files)]
    UI --> DB --> OB
    UI --> FS
  end

  subgraph Akamai["Akamai Cloud · ca-central (Toronto)"]
    NB[NodeBalancer + Cloud Firewall]
    subgraph LKE["LKE cluster (staging and prod are separate clusters)"]
      API[API\nFastify, TypeScript]
      WK[Workers\ninsights · STT · recap · export · notify]
      STT[faster-whisper\nCPU pool]
      S3[SeaweedFS S3 gateway\non encrypted Block Storage]
    end
    PG[(Managed PostgreSQL\n+ PostGIS · queue · idempotency)]
  end

  subgraph Ext["External services (no buyer personal data sent)"]
    GMP[Google Routes / Geocoding]
    STRIPE[Stripe Billing]
    MAIL[Email: Amazon SES ca-central-1]
    PUSH[Expo Push]
    OD[Ontario open data loaders\nschools · flood · hydro · ODB]
  end

  OB -- "POST /v1/sync/push" --> NB --> API
  API -- "GET /v1/sync/pull?cursor" --> NB
  FS -- "presigned PUT" --> S3
  API <--> PG
  WK <--> PG
  WK --> STT
  WK --> S3
  WK --> GMP
  API <-- webhooks --> STRIPE
  WK --> MAIL
  WK --> PUSH
  OD --> PG
```

## 2. Stack decisions (defaults challenged where needed)

| Layer | Choice | Why, and what I rejected |
|---|---|---|
| Mobile | **Expo SDK (React Native) + TypeScript, expo-router** | Kept from your defaults. Tablet layouts through responsive split views, not a separate app. |
| Local data | **expo-sqlite + Drizzle ORM, plus our own outbox sync** | Expo SQLite has live queries ([Expo blog](https://expo.dev/blog/what-synced-in-app-sqlite-brings-to-expo-apps)) **[V]**. Rejected WatermelonDB: it needs community plugins and patches on recent Expo SDKs and its maintenance has slowed ([setup guide](https://dev.to/fasthedeveloper/watermelondb-expo-sdk-54-the-complete-mobile-offline-first-setup-guide-that-actually-works-5he5)) **[P]**. PowerSync is a good product, but our data is mostly owned by one writer, so a hand-rolled outbox is simpler and keeps every byte in Toronto. |
| API + workers | **Node.js 22 LTS, Fastify, Zod schemas shared with the app** | One language end to end. Schemas double as the API contract. |
| Queue | **pg-boss on PostgreSQL** | Job enqueue commits in the same transaction as the business write (transactional outbox, without the extra broker). It has native `singletonKey` for job-level dedupe. |
| Database | **Akamai Managed PostgreSQL in `ca-central`** with PostGIS | Managed Databases are listed for Toronto **[V]** (public regions API, 2026-11-26). **PostGIS availability on the managed service is [U].** Fallback: CloudNativePG operator on LKE with encrypted Block Storage. |
| Photos and audio | **SeaweedFS (Apache 2.0) S3 gateway on LKE, on encrypted Block Storage in Toronto** | **Akamai Object Storage is not offered in Toronto** **[V]**. MinIO Community moved to maintenance mode in Dec 2025 and was archived in Feb 2026 ([InfoQ](https://www.infoq.com/news/2025/12/minio-s3-api-alternatives)) **[P]**, so it's out. Garage is AGPLv3 and has no bucket versioning **[P]**. See decision Q-A below. |
| Speech-to-text | **Self-hosted faster-whisper on CPU nodes, `small` or `medium` model, int8** | Voice notes are short and can be transcribed a few minutes later, so CPU is fine. Large-v3-turbo is much slower than `small` on CPU ([ailia benchmark](https://medium.com/axinc-ai/whisper-large-v3-turbo-high-accuracy-and-fast-speech-recognition-model-be2f6af77bdc)) **[P]**. GPU path for later: the `g1-gpu-rtx6000-1` type is USD 1.50/hour per the public types API, and Toronto lists "GPU Linodes" **[V]**. Managed fallbacks that stay in Canada: Amazon Transcribe `ca-central-1` ([AWS endpoints](https://docs.aws.amazon.com/general/latest/gr/transcribe.html)) **[V]** and Azure Speech `canadacentral` ([Azure regions](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/regions)) **[V]**. |
| Maps, geocoding, routing | **Google Maps Platform Routes API with `TRAFFIC_AWARE` and a future weekday departure time; Geocoding API** | Best Canadian traffic data of the options I could confirm. Traffic-aware routing is billed as Pro ([Routes billing](https://developers.google.com/maps/documentation/routes/usage-and-billing)) **[V]**, with per-SKU free monthly caps since March 2025 ([pricing change](https://developers.google.com/maps/billing-and-pricing/march-2025)) **[V]**. We only ever send listing coordinates and public points of interest, never buyer data. **Google's caching and display terms need checking before launch [U].** Alternatives: HERE and TomTom (pricing not confirmed **[U]**); self-hosted Valhalla on OSM for route ordering (no live traffic). |
| Open data | **Nightly loaders into PostGIS** | Ontario schools, conservation authority flood layers (GTA: TRCA, CVC, LSRCA, CLOCA, Conservation Halton), Utility Line, OSM rail, roads and malls, StatCan ODB footprints. Each row carries its source and licence. |
| Billing | **Stripe Billing; realtors subscribe on the web** | The buyer app is free. The realtor app avoids in-app purchase under App Store 3.1.3(c) or (f) ([guidelines](https://developer.apple.com/app-store/review/guidelines/)). Reviewers read 3.1.3(f) narrowly ([forum thread](https://developer.apple.com/forums/thread/781935)) **[P]**. **Rule: no purchase links or prices inside the iOS app at all.** |
| Auth | **Passwordless email code + magic link; short-lived JWT access tokens, rotating refresh tokens** | Buyers join from an invite link. No passwords to store or reset. |
| Email | **Amazon SES in `ca-central-1`** | Keeps invite and recap emails in Canada. |
| PDF / CSV / Excel | **HTML → PDF via headless Chromium in a worker; ExcelJS for .xlsx; plain CSV** | One HTML template serves the app preview and the PDF. |
| Infra as code | **Terraform (linode provider) + Helm**; GitHub Actions; EAS Build with separate `staging` and `production` channels | Staging is a separate LKE cluster, not a namespace in prod. |

## 3. Data model

Postgres is the source of truth. Primary keys are **UUIDv7** generated on the device for
anything created offline, so the device and server agree on IDs without a round trip.

```
realtor            (id, user_id, brokerage_name, reco_registration_no, stripe_customer_id,
                    subscription_status, created_at)
app_user           (id, email_citext UNIQUE, display_name, locale, created_at, erased_at)
story              (id, realtor_id, title, jurisdiction_code 'CA-ON', max_price_cents,
                    status active|archived, created_at, archived_at)
story_member       (story_id, user_id, role realtor|buyer, joined_at, removed_at,
                    PRIMARY KEY (story_id, user_id))
invitation         (id, story_id, email_citext, token_hash, expires_at, accepted_at,
                    UNIQUE (story_id, email_citext))
consent            (id, user_id, story_id, purpose, text_version, text_sha256,
                    granted_at, revoked_at)          -- TRESA s.12 written consent + PIPEDA
area_preference    (id, story_id, label, geom geography(MultiPolygon), source preset|drawn|text)
criterion          (id, story_id, kind must|nice, label, preset_key NULL,
                    rule jsonb NULL,                 -- e.g. {"field":"beds","op":">=","value":3}
                    sort_order, created_by, version)
criterion_weight   (criterion_id, user_id, weight 0..5, PRIMARY KEY (criterion_id, user_id))
listing            (id, story_id, source paste|url|manual|ddf|vow, source_ref,
                    mls_number, address_line, municipality, postal_code,
                    location geography(Point), price_cents, property_type, beds, baths,
                    sqft_range, lot_frontage_ft, lot_depth_ft, taxes_annual_cents, taxes_year,
                    condo_fee_monthly_cents, basement_second_unit buyer-entered,
                    facts jsonb, status shared|withdrawn, version, shared_by, shared_at,
                    UNIQUE (story_id, mls_number), UNIQUE (story_id, address_key))
listing_insight    (listing_id, kind schools|drive_times|orientation|hazards|monthly_cost,
                    input_hash, payload jsonb, sources jsonb, computed_at,
                    PRIMARY KEY (listing_id, kind))
shortlist_vote     (listing_id, user_id, state want|maybe|pass, updated_at, version)
showing            (id, story_id, listing_id, starts_at, ends_at, status booked|done|cancelled,
                    route_position, version)
capture            (id, showing_id, user_id, overall_rating, summary_comment,
                    started_at, completed_at, version, UNIQUE (showing_id, user_id))
capture_item       (capture_id, criterion_id, met boolean NULL, rating bad|good|better|best NULL,
                    comment, PRIMARY KEY (capture_id, criterion_id))
media              (id, capture_id, user_id, kind photo|audio, room_tag, object_key,
                    sha256, bytes, upload_state pending|stored, created_at)
transcript         (media_id, model_id, text, status, error, UNIQUE (media_id, model_id))
ranking_snapshot   (id, story_id, as_of, input_hash, payload jsonb, UNIQUE (story_id, input_hash))
export_artifact    (id, story_id, format pdf|csv|xlsx, snapshot_id, object_key, expires_at,
                    UNIQUE (story_id, format, snapshot_id))
jurisdiction_rate  (jurisdiction_code, kind ltt|mltt|property_tax, effective_from, effective_to,
                    table jsonb, source_url)          -- dated, never hard-coded
dataset_version    (dataset, version, licence, source_url, loaded_at)

-- reliability plumbing
idempotency_record (scope, key, request_sha256, state in_flight|done, status_code,
                    response jsonb, created_at, expires_at, PRIMARY KEY (scope, key))
applied_mutation   (user_id, mutation_id, entity, entity_id, result jsonb, applied_at,
                    PRIMARY KEY (user_id, mutation_id))
processed_event    (source stripe|ses|..., event_id, processed_at, PRIMARY KEY (source, event_id))
sent_notification  (dedupe_key PRIMARY KEY, channel, sent_at)
erasure_request    (user_id PRIMARY KEY, requested_at, completed_at, report jsonb)
audit_log          (id, actor_user_id, story_id, action, entity, entity_id, at)
change_feed        (seq bigserial, story_id, entity, entity_id, op, version, at)  -- drives pull
```

**Who may write what**, which is the reason sync conflicts stay rare:

| Data | Writer | Conflict rule |
|---|---|---|
| capture, capture_item, media, shortlist_vote, criterion_weight | that buyer only | None possible: one writer per row |
| criterion, area_preference, max_price | any buyer in the story | Per-field last-writer-wins on `version`; the losing value goes into the change feed so the app can show "Alex changed max price from $1.10 M to $1.15 M" |
| listing, showing | realtor only | Realtor's write wins; buyers' copies refresh on pull |

## 4. Listing import at MVP (decision D1)

Import is built around a `ListingSource` interface with one adapter per route:

| Adapter | MVP status | What it does | Why this is safe enough |
|---|---|---|---|
| `PasteParser` | **On** | Realtor pastes text from their MLS client report (or the share sheet sends it). We extract facts: MLS number, address, price, type, beds, baths, square-footage range, lot size, taxes and tax year, maintenance fee, basement, parking, possession. | The realtor is the licensee sharing with their own client. We keep **facts only**. Facts on their own were found not to be a "substantial taking" in *Century 21 v. Zoocasa* ([CREA commentary](https://www.crea.ca/cafe/copyright-scraping-and-you-oh-my), [Geist summary](https://www.michaelgeist.ca/2011/09/zoocasa-case)) **[P]**. Remarks and photos are dropped at parse time. |
| `UrlParser` | **On** | Pulls the MLS number and address out of the URL string itself for realtor.ca, brokerage and HouseSigma-style links. **It never fetches the page.** Geocodes the address. The realtor confirms and fills in the price. | CREA treats scraping realtor.ca as a breach of its terms and sends cease-and-desist letters ([CREA Café](https://www.crea.ca/cafe/copyright-scraping-and-you-oh-my)) **[V]**. Parsing a URL someone pasted is not scraping. |
| `ManualEntry` | **On** | Form with the same fields. | — |
| `DdfNationalPool` | Built, **off** | CREA DDF® National Shared Pool (RETS/OData) on behalf of opted-in realtors. | Needs our CREA Technology Provider agreement ($1,500 onboarding) ([CREA](https://www.realtor.ca/ddf/technology-providers)) **[V]**. |
| `PropTxVow` | Built, **off** | PropTx/TRREB VOW via RESO Web API, includes sold data. | Needs the brokerage's VOW agreement and PropTx vendor approval ([TRREB](https://oas.trreb.ca/oas/common/VOW_Data_Feed.jsp)) **[V]**. |

The original link is always kept and opens in the device browser, so buyers still see
photos where the realtor is licensed to show them. Turning on a feed adapter later is a
config change; the listing schema already has `source` and `source_ref`.

## 5. Listing dashboard: how each panel is computed

| Panel | Method | Honesty rule |
|---|---|---|
| Schools | Nearest 3 per board type (English public, English Catholic, French public, French Catholic) within 5 km, plus French immersion sites where the board publishes them (TDSB first) | Labelled "nearest", with a link to the board's address lookup. Never "your school". |
| Drive times | Routes API, departure **next Tuesday 08:00** and return 17:30 local time, to each school, the nearest hospital (OSM `amenity=hospital`) and the nearest plaza (`shop=mall` or retail landuse) | Computed once at share time, cached in `listing_insight`, and recomputed only if the address changes |
| Orientation | Geocode → ODB footprint containing the point → nearest named road (OSM) → the footprint edge facing that road → **bearing of that edge's outward normal, from the house outward** → 8-point compass | Confidence high/medium/low (corner lot, missing footprint, multiple roads); one tap to override. **Driveway direction** defaults to the frontage road and the buyer confirms it. |
| Nearby issues | PostGIS distance to: transmission lines (Utility Line + OSM `power=line`), rail, 400-series and arterial roads, regulated flood hazard polygons | "No data for this area" is never shown as "no risk". Each hit cites its dataset and date. |
| Monthly cost | Property tax (listing figure if given, else municipal residential rate × price, flagged "estimate") + utilities heuristic by type and size + condo fee; one-off **Ontario LTT + Toronto MLTT** from `jurisdiction_rate` tables effective on the expected closing date | Ontario brackets 0.5 % to 2.5 % ([ontario.ca](https://ontario.ca/LandTaxes)) and Toronto's graduated brackets from 1 April 2026 ([toronto.ca](https://www.toronto.ca/services-payments/property-taxes-utilities/municipal-land-transfer-tax-mltt/municipal-land-transfer-tax-mltt-rates-and-fees)) **[P]**: rates are loaded from the official pages and unit-tested against their worked examples. First-time-buyer rebates are a yes/no toggle, with no personal financial data. |

## 6. Ranking

1. **Hard filters**: `price ≤ max_price` and every must-have whose `rule` can be evaluated.
   A must-have with no rule (free text), or with missing data, is **"unverified"**, not
   failed, until a buyer ticks it during capture. A failure anywhere drops the home to the
   "failed" group, and the app shows which rule it failed.
2. **Per-buyer score** = Σ(weightᵢ × ratingᵢ) / Σ(weightᵢ × 3), with bad=0, good=1,
   better=2, best=3. Before a showing, auto-evaluable rules count as best/bad. After it,
   the buyer's own ratings replace them.
3. **Combined score** = mean of the buyers' scores (tie-break: the lower individual score,
   so a home one partner hates doesn't win).
4. **Disagreement flag** when two buyers' scores differ by ≥ 0.25, or any item differs by
   ≥ 2 rating steps. The flag names the items ("Sam rated the kitchen *best*, Alex *bad*").

Rankings are pure functions of their inputs. `ranking_snapshot.input_hash` makes
recomputing them free and repeatable.

## 7. API surface (REST, `/v1`, JSON, Zod-validated)

| Method + path | Purpose |
|---|---|
| `POST /auth/code`, `POST /auth/verify`, `POST /auth/refresh` | Passwordless login |
| `POST /stories`, `PATCH /stories/:id`, `POST /stories/:id/archive` | Realtor manages stories |
| `POST /stories/:id/invitations`, `POST /invitations/:token/accept` | Invite buyers; acceptance records consent |
| `POST /stories/:id/listings/import` `{source, text|url|fields}` | Parse → preview (no write) |
| `POST /stories/:id/listings` | Share a confirmed listing (enqueues insight jobs) |
| `PATCH /listings/:id`, `POST /listings/:id/withdraw` | RECO 5.3: prompt correction or withdrawal |
| `PUT /listings/:id/vote` | Shortlist want/maybe/pass |
| `POST /stories/:id/showings`, `PATCH /showings/:id` | Mark booked; reorder |
| `POST /stories/:id/showings/route?date=` | Suggested order from time slots + drive times |
| `POST /sync/push`, `GET /sync/pull?cursor=` | Offline sync (captures, items, weights, votes) |
| `POST /media` → presigned PUT; `POST /media/:id/complete` | Photo/audio upload |
| `GET /stories/:id/ranking?from=&to=`, `GET /stories/:id/recap?date=` | Ranking and day recap |
| `POST /stories/:id/exports` `{format}`, `GET /exports/:id` | PDF / CSV / XLSX |
| `GET /me/data-export`, `POST /me/erase` | PIPEDA access and deletion |
| `POST /billing/checkout`, `POST /billing/portal`, `POST /webhooks/stripe` | Web-only billing |

## 8. Idempotency keys: every state-changing path

Analogy: a coat check. You get a numbered ticket when you hand over your coat. Hand the same
ticket over twice and you get the same coat back, not a second one. The *ticket* is the key,
the coat-check ledger is where it's stored, and the TTL is how long the ledger keeps old
tickets.

HTTP behaviour follows the IETF `Idempotency-Key` header draft
([draft-ietf-httpapi-idempotency-key-header](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/)) **[V]**.

| # | Operation | Key | Stored in | TTL | On duplicate |
|---|---|---|---|---|---|
| 1 | Any mutating REST call (POST/PATCH/PUT/DELETE) | `Idempotency-Key` header, client UUIDv7; scope `user_id:METHOD:route` | `idempotency_record`, written in the same transaction as the business change | 24 h | Same body hash → replay the stored status and body, with `Idempotent-Replayed: true`. Different body → `422`. First request still running → `409` + `Retry-After: 1`. Missing key on a mutating call → `400`. |
| 2 | Offline sync write (`/sync/push`, each mutation) | `mutation_id` UUIDv7 made on the device at the moment of the tap; scope `user_id` | `applied_mutation` | 180 days (well beyond any realistic offline gap; the device keeps the outbox until acked) | Return the original ack and result; the device drops it from its outbox. Entity `version` checks still run for shared fields. |
| 3 | Create entities offline (capture, media, criterion…) | Client-generated UUIDv7 primary key | The entity table's PK | Life of the row | `INSERT … ON CONFLICT (id) DO NOTHING`, then return the existing row |
| 4 | Share a listing | `(story_id, mls_number)` or `(story_id, address_key)` unique, plus #1 | Unique indexes on `listing` | Life of the row | `200` with the existing listing and `duplicate: true`; no second insight run |
| 5 | Invite a buyer | `(story_id, email)` unique | `invitation` | Until accepted or 14 days | Same invitation returned; the email is resent at most once per 10 min (key #10) |
| 6 | Media upload | `media.id` (device UUIDv7) + `sha256` | `media` row; object key `stories/{story}/media/{media_id}` | Life of the row | Re-PUT of the same bytes overwrites an identical object; `complete` on a stored row is a no-op. A different `sha256` for the same id → `409`. |
| 7 | Transcription job (queue consumer) | `stt:{media_id}:{model_id}` as pg-boss `singletonKey` | pg-boss job table + `UNIQUE (media_id, model_id)` on `transcript` | Permanent (unique constraint) | Second enqueue is ignored; a redelivered job finds the transcript and exits |
| 8 | Listing insight jobs | `insight:{listing_id}:{kind}:{input_hash}` where the hash covers coordinates, dataset versions and rate-table version | `listing_insight.input_hash` | Until the inputs change | Same hash → skip the external API call entirely. This also caps Google spend. |
| 9 | Day recap / ranking snapshot job | `recap:{story_id}:{local_date}:{input_hash}` | `ranking_snapshot UNIQUE (story_id, input_hash)` | 2 years (story retention) | Reuse the snapshot |
| 10 | Notifications (email, push) consumer | `notify:{event_id}:{recipient_id}:{channel}` | `sent_notification` | 30 days | Skip the send |
| 11 | Export job | `export:{story_id}:{format}:{snapshot_id}` | `export_artifact` unique | 7 days (file expires, row kept) | Return the same artifact URL; regenerate only if the file has expired |
| 12 | Stripe webhook consumer | Stripe `event.id` | `processed_event` | 30 days (longer than Stripe's 3-day retry window, [Stripe webhooks](https://docs.stripe.com/webhooks)) **[V]** | `200` immediately, no side effects |
| 13 | Outbound Stripe calls (checkout, plan change) | `stripe:{realtor_id}:{action}:{client_request_id}` sent as Stripe's `Idempotency-Key` | Stripe (keys kept at least 24 h, [Stripe docs](https://docs.stripe.com/api/idempotent_requests)) **[V]** + our row #1 | 24 h | Stripe returns the original result |
| 14 | Account erasure (PIPEDA) | `erase:{user_id}` | `erasure_request` PK | Permanent minimal record (who, when, what was deleted) | Returns current status; never runs twice |
| 15 | Open data loaders (nightly jobs) | `load:{dataset}:{source_version}` | `dataset_version` | Permanent | Skip if this version is already loaded; loads swap tables atomically |
| 16 | Showing route ordering | Pure function of `(date, showing ids, slots, drive-time hash)` | Not stored, recomputed | — | Same input gives the same order |

## 9. Non-functional requirements

| NFR | Target | How |
|---|---|---|
| Capture time | **< 60 s per house** for a profile of 5 must-haves + 8 good-to-haves | One screen; must-haves pre-filled from auto-evaluation; one tap per rating; hold-to-record voice; camera opens with the last room tag. Measured in usability tests with a stopwatch. |
| Offline | 100 % of capture, ratings, photos and voice work with no signal | SQLite + outbox; media queued on the file system |
| Sync | p95 < 10 s from reconnect to all mutations acked (no media); zero lost writes | Idempotent push (#2), exponential backoff, background fetch |
| API latency | p95 < 300 ms for reads, < 500 ms for writes, in Toronto | Single-region, connection pooling |
| Availability | 99.5 % monthly at MVP | 3-node LKE pool, Managed PG with standby (if offered **[U]**) |
| Durability | RPO 1 h, RTO 4 h | PG point-in-time recovery; SeaweedFS replication factor 2 across nodes + nightly encrypted copy to a second Canadian location (Q-A) |
| Data residency | All personal data at rest in Canada | Toronto only; SES `ca-central-1`; Google receives only listing coordinates |
| Security | TLS 1.2+, encryption at rest, least privilege | Block Storage encryption and disk encryption are listed for Toronto **[V]**; Cloud Firewall; per-story authorization check on every query |
| Privacy (PIPEDA + TRESA s.12) | Consent before any buyer data is collected; access export within 30 days; deletion on request | Versioned consent text; `/me/data-export` (JSON + CSV); `/me/erase` with an audit record. The 30-day access deadline is PIPEDA s. 8(3) ([OPC](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/p_principle/principles/p_access/)) **[V]** |
| Retention | Archived stories deleted 24 months after archive (configurable per realtor) | Nightly job, idempotent (#15 pattern) |
| Accessibility | WCAG 2.1 AA for colour contrast and tap targets ≥ 44 pt | Design tokens |
| Portability | US later | `jurisdiction_code` on story; a `Jurisdiction` module provides rate tables, school-board model, hazard sources and units |
| Environments | Staging before production, always | Separate LKE clusters and databases; EAS `staging` channel; production deploy needs a green staging smoke test and a manual approval in GitHub Actions |

## 10. Rough monthly run cost at pilot scale [U]

Order of magnitude only. Exact Linode prices for compute, managed PG and block storage come
from the live pricing API once Terraform is written.

| Item | Estimate (USD/month) |
|---|---|
| LKE prod: 3 × 4 GB shared nodes + NodeBalancer | ~ 80–100 |
| Managed PostgreSQL, 1 primary + standby | ~ 60–130 |
| Block Storage for SeaweedFS, 200 GB × 2 replicas | ~ 40 |
| Staging (smaller copy, can be scaled down at night) | ~ 60 |
| Google Routes + Geocoding (≈ 15 destinations × 2 directions per listing, cached) | within free caps for the pilot; ~USD 5–15 per 1,000 listings after that **[U]** |
| Stripe, SES, Expo push | per-use, small |

## 11. Decisions I need from you

- **Q-A, photo/audio storage** (because Toronto has no Akamai Object Storage):
  1. *(Recommended)* SeaweedFS on LKE in Toronto. Everything stays on Akamai and in
     Canada, but we operate the storage ourselves.
  2. Akamai Object Storage in Chicago (`us-ord`). Simplest, but photos and voice notes
     leave Canada, which breaks your residency requirement.
  3. Amazon S3 `ca-central-1` for objects only. Stays in Canada, adds a second cloud.
- **Q-B, maps:** go with Google (best traffic data, paid after free caps), or prefer HERE/TomTom pending a price check?
- **Q-C, voice notes:** OK with self-hosted faster-whisper on CPU (transcripts arrive within a few minutes, not instantly)?
- **Q-D, retention:** is 24 months after archive the right default?
