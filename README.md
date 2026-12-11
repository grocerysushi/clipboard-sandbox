# Bellhaven CRM Reconciliation System

A zero-dependency Node.js pipeline and local human-in-the-loop review application that scrapes **Bellhaven Senior Living**'s public website, reconciles all communities against the CRM sandbox API, enforces the **Change of Ownership (CHOW) billing SOP**, and writes changes back to the CRM **only after explicit reviewer approval**.

---

## Quick Start

Requires **Node.js 18+** (no `npm install` needed — uses only Node.js built-ins).

1. **Configure your CRM token:**
   ```bash
   cp .env.example .env
   # Edit .env and set CRM_API_TOKEN=<your_token>
   ```
2. **Run the read-only sync pipeline** (scrapes website + reads CRM + builds review queue; writes *nothing* to CRM):
   ```bash
   npm run sync
   ```
3. **Start the local review app:**
   ```bash
   npm run review
   # Open http://localhost:3456
   ```
4. **Run automated tests:**
   ```bash
   npm test
   ```

---

## Architecture

```
src/
├── scraper.js     # Crawls /, /about, and paginated /communities?page=N + all detail pages
├── normalize.js   # USPS street/directional standardization, PO Box detection, name & care mapping
├── crmClient.js   # Paginated read/write client for /api/v1/accounts and /api/v1/contacts
├── matcher.js     # Multi-stage matching, survivor selection, CHOW SOP, orphan/divestiture detection
├── store.js       # Atomic JSON state store with fingerprint-based decision memory (idempotent re-runs)
├── apply.js       # Approval-only CRM writer (enforces atomic 2-step CHOW create + link)
├── sync.js        # Read-only sync orchestrator
├── cli.js         # CLI entrypoint (`npm run sync`, `npm run status`)
└── server.js      # Local review web app (`npm run review`)
public/
├── index.html     # Review queue UI (KPIs, filters, side-by-side evidence, diff table, payload preview)
├── styles.css
└── app.js
.github/workflows/
└── daily-sync.yml # Scheduled daily GitHub Actions workflow (06:00 UTC)
```

---

## Writeup

### 1. Matching Approach & Edge Cases Handled

Reconciling healthcare facilities by name alone is notoriously error-prone because acquisitions rebrand facilities while unrelated operators often share generic names (e.g., *Amberly Manor*). The pipeline therefore uses a **physical-address-first, multi-stage matching strategy** backed by contact and phone corroboration:

1. **Complete Site Discovery (`src/scraper.js`)**
   - Crawls `/`, `/about`, and all paginated `/communities?page=N` pages to collect every `/communities/<slug>` link.
   - **Key catch:** The homepage announces *Bellhaven Meadows of Findlay* in a banner, even though it does not appear in the 34-location paginated `/communities` listing — crawling from `/` captures all **35 communities**.
   - Extracts name, street, city, state, ZIP, care offerings (mapped to CRM `care_type`), administrator, and phone from each detail page.

2. **Multi-Stage Entity Resolution (`src/matcher.js`)**
   - **Stage 1 (Exact Normalized Physical Address):** Standardizes USPS street suffixes (`Boulevard → Blvd`, `Road → Rd`, `Pike → Pk`) and directionals (`Northwest → NW`, `West → W`) alongside normalized city and state. Collects *all* active, non-CHOW-archived CRM accounts at the address to surface duplicates.
   - **Stage 2 (PO Box / Missing Street Fallback):** When a CRM account stores a PO Box (e.g., *Bellhaven of Ashtabula* at `PO Box 517`), matches on same city + state + high name similarity corroborated by Administrator contact (`Ned Green`) and phone.
   - **Stage 3 (Street Number + City/State + High Name Similarity):** Handles minor street typos without allowing false matches on different streets.
   - **False-Positive Protection & Near-Miss Transparency:** Strictly rejects name-only matches across different geographies or street addresses and surfaces them in the UI as *rejected near-misses*:
     - *Amberly Manor* (`Hudson, OH`) is **not** matched to Juniper Point's *Amberly Manor* (`Colorado Springs, CO`).
     - *Bellhaven at Union Square* (`118 Union Square Dr, New Albany, OH`) is **not** matched to Juniper Point's *Union Square Senior Living* (`240 Market St, New Albany, OH`).
     - *Bellhaven of Carlisle* (`Carlisle, PA`) is **not** confused with *Bellhaven of New Carlisle* (`New Carlisle, OH`).
     - *Bellhaven of Maplewood* (`210 Orchard Ln`) is **not** confused with Stonebridge's *Maplewood Senior Care Center* (`431 Main St`).

3. **Duplicate Detection & Survivor Selection**
   - When multiple active CRM records share a physical facility address, a deterministic ranker chooses the surviving record by: (1) revenue/AR history, (2) already under Bellhaven parent, (3) matching Administrator contact, (4) matching phone, (5) contact count, (6) name similarity, (7) exact street match, (8) ID tie-breaker.
   - Losing copies are proposed as `status = "Inactive"` with `duplicate_of_account = <survivor_id>` (covering *Owosso*, *Port Clinton*, *Erie*, *Monroe* [2 legacy copies], and *Kettering* [3 unowned/legacy copies consolidated into 1 surviving Bellhaven account + 2 duplicates]).

4. **CHOW SOP Enforcement (`lifetime_revenue > 0 && outstanding_ar > 0`)**
   - **Inbound acquisitions (e.g., *Bellhaven of Marietta*, *Bellhaven of Tiffin*):** Both sit under *Cedar Trail Communities* with revenue history and positive outstanding AR (`$51,250 / $3,800` and `$84,000 / $12,400`). Rather than re-parenting, approval executes an atomic 2-step write: (1) `POST /api/v1/accounts` to create the new Bellhaven account, then (2) `PATCH /api/v1/accounts/{old_id}` to set `chow_current_account` while preserving the original `parent_id` and `status`. A hard guard in `apply.js` blocks any mutation of `parent_id` on a CHOW old account.
   - **Direct re-parenting when AR = $0 (e.g., *Lima* `$47k / $0`, *Findlay* `$22k / $0`, *Zanesville* `$0 / $0`, *Kettering* `$0 / $0`):** Directly patches `parent_id` to Bellhaven per SOP.
   - **Outbound divestiture CHOW (*Bellhaven of Sandusky*):** No longer on Bellhaven's website, while *Millstone Care of Sandusky* (`Millstone Health Partners`) is active at the exact same address (`2715 Columbus Ave`). Because *Bellhaven of Sandusky* has `$130,000` revenue and `$5,200` outstanding AR, the pipeline preserves the Bellhaven record and proposes linking `chow_current_account` to the Millstone account.
   - **Unexplained website removals (*Alliance*, *Coldwater*):** Active under Bellhaven with no website listing and no acquiring operator record in CRM → flagged `status = "Needs Review"` with an explanatory note rather than assuming closure.

5. **Daily Operation & Re-Run Safety**
   - `.github/workflows/daily-sync.yml` runs `npm run sync` daily at 06:00 UTC (read-only).
   - Every proposal has a deterministic SHA-256 `fingerprint`. `StateStore` skips any proposal whose fingerprint was already `approved` or `rejected`.
   - Furthermore, the matcher excludes `Inactive`, `duplicate_of_account`, and `chow_current_account`-linked records from active matching, ensuring post-CHOW re-runs never falsely flag preserved billing accounts as duplicates or orphans.

---

### 2. How AI Tools Were Used & Verified

- **Used AI to accelerate scaffolding & data auditing:** Generated exploratory scripts to inspect all 35 web pages, 121 CRM accounts, and 67 contacts, then iteratively built the normalization, matcher, review UI, and unit tests.
- **How AI output was checked:**
  - Verified the scraped count (initially 34 from `/communities`) against the homepage copy ("35 communities"), catching the homepage-only *Bellhaven Meadows of Findlay* notice.
  - Audited every single one of the 121 CRM accounts against all 35 locations manually to catch cross-parent divestitures (*Sandusky → Millstone*), triple duplicates (*Monroe*, *Kettering*), PO Box / transposed ZIP edge cases (*Ashtabula*, *Portsmouth*), and false-positive name traps (*Amberly Manor*, *Union Square*).
  - Verified CHOW re-run safety with unit tests simulating post-approval state (confirming preserved AR accounts are never re-flagged as duplicates).
  - Ran `npm run sync` twice back-to-back against the live sandbox to verify `0` new proposals on re-run and `0` unintended CRM mutations prior to human approval.

---

### 3. What I Would Build Next

1. **Multi-operator scraper framework:** Generalize the scraper into operator plugins (HTML, Sitemap, CMS JSON APIs, Playwright fallback for JS-rendered directories) with schema validation and scrape-anomaly circuit breakers (e.g., abort orphan detection if scraped count drops >20% due to a broken selector).
2. **CMS / NPI / State Licensure enrichment:** Cross-reference Medicare CMS Provider Data (CCN / Provider ID) and state LTC licensing feeds to confirm real CHOW dates, detect closures vs. sales for *Needs Review* accounts (*Alliance*, *Coldwater*), and verify bed counts/care types.
3. **Contact & Administrator sync:** Reconcile scraped Administrators against `/api/v1/contacts` (flagging administrator turnover such as *Lima*, *Saline*, *Wooster*, and *Sycamore Ridge* as separate contact-update proposals).
4. **PostgreSQL backing + Slack/Email digest notifications:** Replace the local JSON store with Postgres (with row-level locking, multi-reviewer auth, and optimistic concurrency checks against CRM `updated_at` before applying patches) and send a daily Slack summary when new proposals enter the queue.
