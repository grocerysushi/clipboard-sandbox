const CATEGORY_META = {
  CHOW_TRANSFER: { label: 'CHOW Transfer (SOP)', badge: 'badge-chow' },
  ORPHAN_CHOW_DIVESTITURE: { label: 'Divested CHOW (SOP)', badge: 'badge-chow' },
  REPARENT_ACCOUNT: { label: 'Direct Re-parent', badge: 'badge-reparent' },
  MARK_DUPLICATE: { label: 'Duplicate Cleanup', badge: 'badge-duplicate' },
  CREATE_ACCOUNT: { label: 'New Account', badge: 'badge-create' },
  UPDATE_FIELDS: { label: 'Rebrand / Address Fix', badge: 'badge-update' },
  ORPHAN_MISSING_FROM_SITE: { label: 'Missing from Site', badge: 'badge-orphan' },
  SYNC_ADMINISTRATOR: { label: 'Administrator Sync', badge: 'badge-contact' },
  MINOR_NAME_UPDATE: { label: 'Minor Name Cleanup', badge: 'badge-minor' },
};

let appState = null;
let activeTab = 'pending';
let activeCategory = 'ALL';

const el = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(val) {
  return `$${Number(val || 0).toLocaleString('en-US')}`;
}

function crmAccountLink(accountId) {
  if (!accountId || !appState?.crm_browser_url) return '#';
  return `${appState.crm_browser_url}/${encodeURIComponent(accountId)}`;
}

function showToast(message, type = 'info', linkHtml = '') {
  const area = el('toast-area');
  const div = document.createElement('div');
  div.className = `toast toast-${type}`;
  div.innerHTML = `<span>${esc(message)} ${linkHtml}</span><button class="btn btn-link" onclick="this.parentElement.remove()">Dismiss</button>`;
  area.prepend(div);
}

async function fetchState() {
  const res = await fetch('/api/state');
  if (!res.ok) throw new Error(`Failed to load state (${res.status})`);
  appState = await res.json();
  render();
}

function renderKpis() {
  const cbEl = el('circuit-breaker-banner');
  if (cbEl) {
    if (appState.scrape_health?.tripped) {
      cbEl.innerHTML = `<div class="circuit-banner">&#9888; SCRAPE CIRCUIT BREAKER TRIPPED: ${esc(appState.scrape_health.reason)}</div>`;
    } else {
      cbEl.innerHTML = '';
    }
  }

  const proposals = appState.proposals || [];
  const pending = proposals.filter((p) => p.status === 'pending');
  const approved = proposals.filter((p) => p.status === 'approved');
  const rejected = proposals.filter((p) => p.status === 'rejected');
  const chowPending = pending.filter((p) => p.chow_check?.triggered);

  el('count-pending').textContent = pending.length;
  el('count-approved').textContent = approved.length;
  el('count-rejected').textContent = rejected.length;
  el('count-clean').textContent = (appState.clean_matches || []).length;

  el('crm-browser-link').href = appState.crm_browser_url || '#';
  el('last-sync-pill').textContent = appState.last_sync
    ? `Last sync: ${new Date(appState.last_sync.run_at).toLocaleString()}`
    : 'Not synced yet';

  el('kpi-grid').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Website Locations</div>
      <div class="kpi-value">${appState.last_sync?.website_locations ?? 0}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Pending Review</div>
      <div class="kpi-value">${pending.length}</div>
    </div>
    <div class="kpi-card kpi-alert">
      <div class="kpi-label">CHOW SOP Pending</div>
      <div class="kpi-value">${chowPending.length}</div>
    </div>
    <div class="kpi-card kpi-good">
      <div class="kpi-label">Approved &amp; Written</div>
      <div class="kpi-value">${approved.length}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Rejected</div>
      <div class="kpi-value">${rejected.length}</div>
    </div>
    <div class="kpi-card kpi-good">
      <div class="kpi-label">Clean Matches</div>
      <div class="kpi-value">${(appState.clean_matches || []).length}</div>
    </div>
  `;
}

function renderFilters(filteredByTab) {
  const bar = el('filter-bar');
  if (activeTab === 'clean' || activeTab === 'audit') {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';

  const counts = {};
  for (const p of filteredByTab) {
    counts[p.category] = (counts[p.category] || 0) + 1;
  }

  const pills = [
    `<button class="filter-pill ${activeCategory === 'ALL' ? 'active' : ''}" data-cat="ALL">All (${filteredByTab.length})</button>`,
  ];
  for (const [cat, meta] of Object.entries(CATEGORY_META)) {
    if (counts[cat]) {
      pills.push(
        `<button class="filter-pill ${activeCategory === cat ? 'active' : ''}" data-cat="${cat}">${esc(meta.label)} (${counts[cat]})</button>`
      );
    }
  }
  bar.innerHTML = pills.join('');
  bar.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeCategory = btn.dataset.cat;
      render();
    });
  });
}

function renderProposalCard(p) {
  const meta = CATEGORY_META[p.category] || { label: p.category, badge: 'badge-minor' };
  const isChow = Boolean(p.chow_check?.triggered);

  const chowBannerHtml = p.chow_check?.applicable
    ? `<div class="chow-banner ${isChow ? 'triggered' : 'safe'}">
        <span>${isChow ? '&#9888; CHOW SOP REQUIRED:' : '&#10003; CHOW SOP CHECK:'}</span>
        <span>${esc(p.chow_check.reason)}</span>
      </div>`
    : '';

  const websitePanel = p.location
    ? `<div class="panel">
        <h4>
          <span>Bellhaven Website (Source of Truth)</span>
          <a class="btn btn-link" href="${esc(p.location.url)}" target="_blank" rel="noopener">View Page &#8599;</a>
        </h4>
        <dl class="kv-list">
          <dt>Name</dt><dd>${esc(p.location.name)}</dd>
          <dt>Address</dt><dd>${esc(p.location.street)}, ${esc(p.location.city)}, ${esc(p.location.state)} ${esc(p.location.zip)}</dd>
          <dt>Care Offerings</dt><dd>${esc((p.location.care_offerings || []).join(', '))} <span class="mono">(${esc(p.location.care_type)})</span></dd>
          <dt>Administrator</dt><dd>${esc(p.location.administrator || '—')}</dd>
          <dt>Phone</dt><dd>${esc(p.location.phone || '—')}</dd>
        </dl>
      </div>`
    : `<div class="panel">
        <h4><span>Bellhaven Website</span></h4>
        <p style="margin:0;color:var(--red);font-size:13px;font-weight:600;">Not found anywhere on Bellhaven Senior Living website directory.</p>
        ${
          p.surviving_account
            ? `<p style="margin:8px 0 0;font-size:13px;">Active CRM successor at same address: <strong>${esc(p.surviving_account.name)}</strong> (<span class="mono">${esc(p.surviving_account.account_id)}</span>) under <strong>${esc(p.surviving_account.parent_name || 'None')}</strong>.</p>`
            : ''
        }
      </div>`;

  const crmPanel = p.target_account
    ? `<div class="panel">
        <h4>
          <span>Current CRM Account</span>
          <a class="btn btn-link" href="${crmAccountLink(p.target_account.account_id)}" target="_blank" rel="noopener">View in CRM &#8599;</a>
        </h4>
        <dl class="kv-list">
          <dt>Account ID</dt><dd class="mono">${esc(p.target_account.account_id)}</dd>
          <dt>Name</dt><dd>${esc(p.target_account.name)}</dd>
          <dt>Parent</dt><dd>${esc(p.target_account.parent_name || '(No Parent)')}</dd>
          <dt>Address</dt><dd>${esc(p.target_account.billing_street)}, ${esc(p.target_account.billing_city)}, ${esc(p.target_account.billing_state)} ${esc(p.target_account.billing_zip)}</dd>
          <dt>Status / Care</dt><dd>${esc(p.target_account.status)} &middot; ${esc(p.target_account.care_type || '—')}</dd>
          <dt>Billing / AR</dt><dd class="${p.target_account.outstanding_ar > 0 ? 'money-highlight' : ''}">Lifetime Rev: ${money(p.target_account.lifetime_revenue)} &middot; Outstanding AR: ${money(p.target_account.outstanding_ar)}</dd>
          <dt>Contacts</dt><dd>${esc((p.target_account.contacts || []).map((c) => `${c.name} (${c.title})`).join(', ') || 'None')}</dd>
        </dl>
      </div>`
    : `<div class="panel">
        <h4><span>Current CRM Account</span></h4>
        <p style="margin:0;color:var(--green);font-size:13px;font-weight:600;">No matching CRM account exists yet — will create a new account under Bellhaven Senior Living.</p>
      </div>`;

  const survivingPanel =
    p.category === 'MARK_DUPLICATE' && p.surviving_account
      ? `<div class="panel" style="margin-bottom:14px;border-color:#a7f3d0;background:#f0fdf4;">
          <h4>
            <span>Surviving Account (Will Be Kept Active)</span>
            <a class="btn btn-link" href="${crmAccountLink(p.surviving_account.account_id)}" target="_blank" rel="noopener">View Survivor &#8599;</a>
          </h4>
          <div style="font-size:13px;">
            <strong>${esc(p.surviving_account.name)}</strong> (<span class="mono">${esc(p.surviving_account.account_id)}</span>) &middot;
            Parent: <strong>${esc(p.surviving_account.parent_name || 'None')}</strong> &middot;
            ${esc(p.surviving_account.billing_street)}, ${esc(p.surviving_account.billing_city)}, ${esc(p.surviving_account.billing_state)} &middot;
            Contacts: ${esc((p.surviving_account.contacts || []).map((c) => `${c.name} (${c.title})`).join(', ') || 'None')}
          </div>
        </div>`
      : '';

  const diffsHtml =
    (p.field_diffs || []).length > 0
      ? `<table class="diff-table">
          <thead><tr><th>Field</th><th>Before (CRM)</th><th>Proposed After</th></tr></thead>
          <tbody>
            ${p.field_diffs
              .map(
                (d) =>
                  `<tr><td class="mono">${esc(d.field)}</td><td class="diff-before">${esc(d.before || '—')}</td><td class="diff-after">${esc(d.after)}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '';

  const evidenceHtml = `<ul class="evidence-list">${(p.evidence || []).map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;

  const payloadHtml = `<details class="payload-details">
    <summary>Inspect exact CRM API operation(s) (${(p.operations || []).length})</summary>
    <pre>${esc(JSON.stringify(p.operations, null, 2))}</pre>
  </details>`;

  let footerHtml = '';
  if (p.status === 'pending') {
    footerHtml = `
      <input class="note-input" type="text" placeholder="Optional reviewer note (saved in CRM note & audit log)..." id="note-${p.fingerprint}">
      <div class="action-group">
        <button class="btn btn-reject" data-action="reject" data-fp="${p.fingerprint}">Reject</button>
        <button class="btn btn-approve" data-action="approve" data-fp="${p.fingerprint}">Approve &amp; Write to CRM</button>
      </div>
    `;
  } else {
    const apiResults = p.decision?.api_results || [];
    const createdOrUpdatedIds = [...new Set(apiResults.map((r) => r.account_id).filter(Boolean))]
      .map((id) => `<a class="btn btn-link" href="${crmAccountLink(id)}" target="_blank" rel="noopener">Open ${esc(id)} in CRM &#8599;</a>`)
      .join(' ');
    footerHtml = `
      <div class="decision-stamp">
        <span class="badge ${p.status === 'approved' ? 'badge-create' : 'badge-orphan'}">${esc(p.status)}</span>
        <span>${p.decision?.decided_at ? new Date(p.decision.decided_at).toLocaleString() : ''}</span>
        ${p.decision?.reviewer_note ? `<span>&middot; Note: "${esc(p.decision.reviewer_note)}"</span>` : ''}
      </div>
      <div class="action-group">${createdOrUpdatedIds}</div>
    `;
  }

  return `
    <article class="proposal-card ${isChow ? 'chow-card' : ''}" data-fp="${p.fingerprint}">
      <div class="card-header">
        <div>
          <div class="card-title-row">
            <span class="badge ${meta.badge}">${esc(meta.label)}</span>
            <h3 class="card-title">${esc(p.title)}</h3>
          </div>
          <p class="card-summary">${esc(p.summary)}</p>
        </div>
        <span class="mono" style="color:var(--muted);">ID: ${esc(p.fingerprint)}</span>
      </div>
      ${chowBannerHtml}
      <div class="card-body">
        <div class="compare-grid">${websitePanel}${crmPanel}</div>
        ${survivingPanel}
        ${diffsHtml}
        ${evidenceHtml}
        ${payloadHtml}
      </div>
      <div class="card-footer">${footerHtml}</div>
    </article>
  `;
}

function renderCleanMatches() {
  const rows = appState.clean_matches || [];
  if (rows.length === 0) {
    return `<div class="empty-state">No clean matches recorded yet. Run a sync first.</div>`;
  }
  return `
    <table class="clean-table">
      <thead>
        <tr>
          <th>Facility Name</th>
          <th>Website Address</th>
          <th>CRM Account ID</th>
          <th>Billing / AR</th>
          <th>Match Signals</th>
          <th>CRM</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (r) => `
          <tr>
            <td><strong>${esc(r.location.name)}</strong></td>
            <td>${esc(r.location.street)}, ${esc(r.location.city)}, ${esc(r.location.state)} ${esc(r.location.zip)}</td>
            <td class="mono">${esc(r.account.account_id)}</td>
            <td>Rev ${money(r.account.lifetime_revenue)} / AR ${money(r.account.outstanding_ar)}</td>
            <td style="font-size:12px;color:var(--muted);">${esc((r.evidence || []).slice(0, 2).join(' · '))}</td>
            <td><a class="btn btn-link" href="${crmAccountLink(r.account.account_id)}" target="_blank" rel="noopener">Open &#8599;</a></td>
          </tr>
        `
          )
          .join('')}
      </tbody>
    </table>
  `;
}

function renderAuditLog() {
  const logs = appState.audit_log || [];
  if (logs.length === 0) {
    return `<div class="empty-state">No sync runs or review decisions recorded yet.</div>`;
  }
  return `
    <table class="clean-table">
      <thead>
        <tr><th>Timestamp</th><th>Action</th><th>Details</th></tr>
      </thead>
      <tbody>
        ${logs
          .map((item) => {
            const detail =
              item.action === 'SYNC_RUN'
                ? `Locations: ${item.details.website_locations}, New proposals: ${item.details.new_proposals}, Pending unchanged: ${item.details.unchanged_pending}, Skipped decided: ${item.details.skipped_already_decided}, Clean matches: ${item.details.clean_matches}`
                : `${item.title} (${item.category})${item.reviewer_note ? ` — "${item.reviewer_note}"` : ''}`;
            return `
              <tr>
                <td class="mono">${esc(new Date(item.timestamp).toLocaleString())}</td>
                <td><span class="badge ${item.action === 'PROPOSAL_APPROVED' ? 'badge-create' : item.action === 'PROPOSAL_REJECTED' ? 'badge-orphan' : 'badge-reparent'}">${esc(item.action)}</span></td>
                <td>${esc(detail)}</td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;
}

function render() {
  if (!appState) return;
  renderKpis();

  const allProposals = appState.proposals || [];
  const byTab = allProposals.filter((p) => p.status === activeTab);
  renderFilters(byTab);

  const area = el('content-area');
  if (activeTab === 'clean') {
    area.innerHTML = renderCleanMatches();
    return;
  }
  if (activeTab === 'audit') {
    area.innerHTML = renderAuditLog();
    return;
  }

  const visible = activeCategory === 'ALL' ? byTab : byTab.filter((p) => p.category === activeCategory);
  if (visible.length === 0) {
    area.innerHTML = `<div class="empty-state">No ${esc(activeTab)} proposals${activeCategory !== 'ALL' ? ` in category ${esc(activeCategory)}` : ''}.</div>`;
    return;
  }

  area.innerHTML = visible.map(renderProposalCard).join('');

  area.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fp = btn.dataset.fp;
      const action = btn.dataset.action;
      const noteInput = el(`note-${fp}`);
      const reviewerNote = noteInput ? noteInput.value.trim() : '';

      const card = btn.closest('.proposal-card');
      card.querySelectorAll('button').forEach((b) => (b.disabled = true));
      btn.textContent = action === 'approve' ? 'Writing to CRM...' : 'Rejecting...';

      try {
        const res = await fetch(`/api/proposals/${fp}/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reviewer_note: reviewerNote }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

        if (action === 'approve') {
          const ids = [...new Set((data.api_results || []).map((r) => r.account_id).filter(Boolean))];
          const links = ids
            .map((id) => `<a class="btn btn-link" href="${crmAccountLink(id)}" target="_blank" rel="noopener">Verify ${esc(id)} in CRM &#8599;</a>`)
            .join(' ');
          showToast(`Approved & written to CRM: ${data.proposal.title}`, 'success', links);
        } else {
          showToast(`Rejected (no CRM changes made, won't re-propose on re-run): ${data.proposal.title}`, 'info');
        }
        await fetchState();
      } catch (err) {
        showToast(`Failed to ${action} proposal: ${err.message}`, 'error');
        await fetchState();
      }
    });
  });
}

document.querySelectorAll('.tab').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tabBtn.classList.add('active');
    activeTab = tabBtn.dataset.tab;
    activeCategory = 'ALL';
    render();
  });
});

el('sync-btn').addEventListener('click', async () => {
  const btn = el('sync-btn');
  btn.disabled = true;
  btn.textContent = 'Syncing (Read-Only)...';
  try {
    const res = await fetch('/api/sync', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const s = data.run_summary;
    showToast(
      `Sync complete: ${s.website_locations} locations scraped · ${s.new_proposals} new · ${s.unchanged_pending} pending · ${s.skipped_already_decided} already-decided skipped.`,
      'info'
    );
    await fetchState();
  } catch (err) {
    showToast(`Sync failed: ${err.message}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Re-run Sync (Read-Only)';
  }
});

fetchState().catch((err) => {
  el('content-area').innerHTML = `<div class="empty-state">Error loading app: ${esc(err.message)}</div>`;
});
