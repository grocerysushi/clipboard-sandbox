import fs from 'node:fs';
import path from 'node:path';

function emptyStore() {
  return {
    version: 1,
    last_sync: null,
    last_healthy_location_count: null,
    scrape_health: null,
    sync_history: [],
    bellhaven_parent: null,
    stats: null,
    clean_matches: [],
    // Map of fingerprint -> proposal record (status: 'pending' | 'approved' | 'rejected' | 'superseded')
    proposals: {},
    // Immutable audit trail of all sync runs and approval/rejection actions
    audit_log: [],
  };
}

export class StateStore {
  constructor(storePath) {
    this.storePath = storePath;
  }

  load() {
    if (!fs.existsSync(this.storePath)) {
      return emptyStore();
    }
    const raw = fs.readFileSync(this.storePath, 'utf8');
    return JSON.parse(raw);
  }

  save(state) {
    const dir = path.dirname(this.storePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.storePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.storePath);
  }

  /**
   * Merges a fresh reconciliation run into the persistent state store.
   * Idempotency guarantee:
   * - Already-decided proposals ('approved' or 'rejected') are NEVER re-proposed on re-runs.
   * - Pending proposals that still match keep their first_seen_at timestamp.
   * - Pending proposals that no longer apply (e.g., fixed manually in CRM) are marked 'superseded'.
   */
  recordSyncRun({ scrapeResult, reconciliation, scrapeHealth = null }) {
    const state = this.load();
    const now = new Date().toISOString();
    const seenFingerprints = new Set();

    let newProposals = 0;
    let skippedDecided = 0;
    let unchangedPending = 0;

    for (const prop of reconciliation.proposals) {
      seenFingerprints.add(prop.fingerprint);
      const existing = state.proposals[prop.fingerprint];

      if (existing && (existing.status === 'approved' || existing.status === 'rejected')) {
        // NEVER re-propose an already-decided item!
        existing.last_seen_at = now;
        skippedDecided++;
        continue;
      }

      if (existing && existing.status === 'pending') {
        state.proposals[prop.fingerprint] = {
          ...prop,
          status: 'pending',
          first_seen_at: existing.first_seen_at,
          last_seen_at: now,
          decision: null,
        };
        unchangedPending++;
      } else {
        state.proposals[prop.fingerprint] = {
          ...prop,
          status: 'pending',
          first_seen_at: now,
          last_seen_at: now,
          decision: null,
        };
        newProposals++;
      }
    }

    // Any previously pending proposal not present in the latest run is now resolved/superseded
    let supersededCount = 0;
    for (const [fp, existing] of Object.entries(state.proposals)) {
      if (existing.status === 'pending' && !seenFingerprints.has(fp)) {
        existing.status = 'superseded';
        existing.superseded_at = now;
        supersededCount++;
      }
    }

    const runSummary = {
      run_at: now,
      operator_id: scrapeResult.operator_id || 'bellhaven',
      pages_crawled: scrapeResult.pages_crawled.length,
      website_locations: scrapeResult.location_count,
      crm_accounts_total: reconciliation.stats.crm_accounts_total,
      clean_matches: reconciliation.stats.clean_matches,
      proposals_generated: reconciliation.stats.proposals_generated,
      new_proposals: newProposals,
      unchanged_pending: unchangedPending,
      skipped_already_decided: skippedDecided,
      superseded_pending: supersededCount,
      circuit_breaker_tripped: Boolean(scrapeHealth?.tripped),
    };

    state.last_sync = runSummary;
    state.scrape_health = scrapeHealth;
    if (!scrapeHealth?.tripped && scrapeResult.location_count > 0) {
      state.last_healthy_location_count = scrapeResult.location_count;
    }
    state.sync_history.unshift(runSummary);
    state.sync_history = state.sync_history.slice(0, 30);
    state.bellhaven_parent = reconciliation.bellhaven_parent;
    state.stats = reconciliation.stats;
    state.clean_matches = reconciliation.clean_matches;
    state.audit_log.unshift({
      timestamp: now,
      action: 'SYNC_RUN',
      details: runSummary,
    });
    state.audit_log = state.audit_log.slice(0, 200);

    this.save(state);
    return { state, runSummary };
  }

  recordDecision(fingerprint, { status, reviewer_note = '', api_results = null }) {
    const state = this.load();
    const proposal = state.proposals[fingerprint];
    if (!proposal) {
      throw new Error(`Proposal not found: ${fingerprint}`);
    }
    if (proposal.status !== 'pending') {
      throw new Error(`Proposal ${fingerprint} is already ${proposal.status}`);
    }

    const now = new Date().toISOString();
    proposal.status = status;
    proposal.decision = {
      status,
      decided_at: now,
      reviewer_note,
      api_results,
    };

    state.audit_log.unshift({
      timestamp: now,
      action: status === 'approved' ? 'PROPOSAL_APPROVED' : 'PROPOSAL_REJECTED',
      fingerprint,
      category: proposal.category,
      title: proposal.title,
      reviewer_note,
      api_results,
    });
    state.audit_log = state.audit_log.slice(0, 200);

    this.save(state);
    return proposal;
  }
}
