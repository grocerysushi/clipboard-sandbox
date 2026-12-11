import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyProposal } from '../src/apply.js';
import { reconcile } from '../src/matcher.js';
import { StateStore } from '../src/store.js';

const BH_PARENT = {
  account_id: 'PARENT_BH',
  name: 'Bellhaven Senior Living (Parent Account)',
  parent_id: '',
  parent_name: '',
  billing_street: '',
  billing_city: '',
  billing_state: '',
  billing_zip: '',
  care_type: '',
  status: 'Active',
  lifetime_revenue: 0,
  outstanding_ar: 0,
  chow_current_account: '',
  duplicate_of_account: '',
};

const CT_PARENT = {
  account_id: 'PARENT_CT',
  name: 'Cedar Trail Communities (Parent Account)',
  parent_id: '',
  parent_name: '',
  billing_street: '',
  billing_city: '',
  billing_state: '',
  billing_zip: '',
  care_type: '',
  status: 'Active',
  lifetime_revenue: 0,
  outstanding_ar: 0,
  chow_current_account: '',
  duplicate_of_account: '',
};

function makeAcc(overrides) {
  return {
    account_id: 'ACC_1',
    name: 'Test Facility',
    parent_id: 'PARENT_BH',
    parent_name: 'Bellhaven Senior Living (Parent Account)',
    billing_street: '100 Main St',
    billing_city: 'Columbus',
    billing_state: 'OH',
    billing_zip: '43215',
    care_type: 'Assisted Living',
    status: 'Active',
    phone: '(614) 555-0100',
    lifetime_revenue: 0,
    outstanding_ar: 0,
    chow_current_account: '',
    duplicate_of_account: '',
    note: '',
    ...overrides,
  };
}

function makeLoc(overrides) {
  return {
    slug: 'test-facility',
    url: 'https://example.test/communities/test-facility',
    name: 'Test Facility',
    street: '100 Main St',
    city: 'Columbus',
    state: 'OH',
    zip: '43215',
    care_offerings: ['Assisted Living'],
    care_type: 'Assisted Living',
    administrator: 'Jane Doe',
    phone: '(614) 555-0100',
    discovered_on: ['/communities'],
    ...overrides,
  };
}

test('CHOW SOP: rev > 0 and AR > 0 creates new account and preserves old parent, and re-run is clean', async () => {
  const loc = makeLoc({
    slug: 'bellhaven-of-marietta',
    name: 'Bellhaven of Marietta',
    street: '805 Colegate Dr',
    city: 'Marietta',
    state: 'OH',
    zip: '45750',
    care_offerings: ['Short-Term Rehabilitation & Nursing'],
    care_type: 'Skilled Nursing',
  });
  const oldAcc = makeAcc({
    account_id: 'ACC_OLD_MAR',
    name: 'Bellhaven of Marietta',
    parent_id: 'PARENT_CT',
    parent_name: 'Cedar Trail Communities (Parent Account)',
    billing_street: '805 Colegate Drive',
    billing_city: 'Marietta',
    billing_state: 'OH',
    billing_zip: '45750',
    care_type: 'Skilled Nursing',
    lifetime_revenue: 51250,
    outstanding_ar: 3800,
  });

  const rec = reconcile({ locations: [loc], accounts: [BH_PARENT, CT_PARENT, oldAcc], contacts: [] });
  assert.equal(rec.proposals.length, 1);
  const chowProp = rec.proposals[0];
  assert.equal(chowProp.category, 'CHOW_TRANSFER');
  assert.equal(chowProp.chow_check.triggered, true);
  assert.equal(chowProp.operations.length, 2);
  assert.equal(chowProp.operations[0].type, 'CREATE_ACCOUNT');
  assert.equal(chowProp.operations[1].type, 'PATCH_OLD_CHOW');
  assert.equal('parent_id' in chowProp.operations[1].payload, false);

  // Execute via mock CRM client
  const createdRecords = [];
  const patchedRecords = [];
  const mockCrm = {
    createAccount: async (payload) => {
      const created = makeAcc({
        ...payload,
        account_id: 'ACC_NEW_MAR',
        parent_name: 'Bellhaven Senior Living (Parent Account)',
      });
      createdRecords.push(created);
      return created;
    },
    updateAccount: async (id, payload) => {
      patchedRecords.push({ id, payload });
      Object.assign(oldAcc, payload);
      return oldAcc;
    },
  };

  const results = await applyProposal(chowProp, mockCrm);
  assert.equal(results.length, 2);
  assert.equal(oldAcc.parent_id, 'PARENT_CT'); // Old parent PRESERVED!
  assert.equal(oldAcc.chow_current_account, 'ACC_NEW_MAR');

  // Re-run reconciliation after CHOW approval: must produce 0 proposals and 1 clean match!
  const recAfter = reconcile({
    locations: [loc],
    accounts: [BH_PARENT, CT_PARENT, oldAcc, createdRecords[0]],
    contacts: [{ contact_id: 'C_1', account_id: 'ACC_NEW_MAR', name: 'Jane Doe', title: 'Administrator', is_active: true }],
  });
  assert.equal(recAfter.proposals.length, 0);
  assert.equal(recAfter.clean_matches.length, 1);
  assert.equal(recAfter.clean_matches[0].account.account_id, 'ACC_NEW_MAR');
});

test('Direct re-parent allowed when revenue > 0 but outstanding_ar == 0', () => {
  const loc = makeLoc({
    slug: 'bellhaven-crossings-of-lima',
    name: 'Bellhaven Crossings of Lima',
    street: '3115 N Cole St',
    city: 'Lima',
    state: 'OH',
    zip: '45801',
  });
  const acc = makeAcc({
    account_id: 'ACC_LIMA',
    name: 'Bellhaven Crossings of Lima',
    parent_id: 'PARENT_CT',
    parent_name: 'Cedar Trail Communities (Parent Account)',
    billing_street: '3115 N Cole St',
    billing_city: 'Lima',
    billing_state: 'OH',
    billing_zip: '45801',
    lifetime_revenue: 47000,
    outstanding_ar: 0,
  });

  const rec = reconcile({ locations: [loc], accounts: [BH_PARENT, CT_PARENT, acc], contacts: [], reconcileContacts: false });
  assert.equal(rec.proposals.length, 1);
  assert.equal(rec.proposals[0].category, 'REPARENT_ACCOUNT');
  assert.equal(rec.proposals[0].chow_check.triggered, false);
  assert.equal(rec.proposals[0].operations[0].payload.parent_id, 'PARENT_BH');
});

test('False-positive guards reject same-name/different-state and same-city/different-street', () => {
  const amberlyOh = makeLoc({
    slug: 'amberly-manor',
    name: 'Amberly Manor',
    street: '4390 Darrow Rd',
    city: 'Hudson',
    state: 'OH',
    zip: '44236',
  });
  const unionSq = makeLoc({
    slug: 'bellhaven-at-union-square',
    name: 'Bellhaven at Union Square',
    street: '118 Union Square Dr',
    city: 'New Albany',
    state: 'OH',
    zip: '43054',
  });
  const amberlyCo = makeAcc({
    account_id: 'ACC_CO',
    name: 'Amberly Manor',
    parent_id: 'PARENT_CT',
    billing_street: '918 S Nevada Ave',
    billing_city: 'Colorado Springs',
    billing_state: 'CO',
    billing_zip: '80903',
  });
  const unionWrongSt = makeAcc({
    account_id: 'ACC_MARKET',
    name: 'Union Square Senior Living',
    parent_id: 'PARENT_CT',
    billing_street: '240 Market St',
    billing_city: 'New Albany',
    billing_state: 'OH',
    billing_zip: '43054',
  });

  const rec = reconcile({
    locations: [amberlyOh, unionSq],
    accounts: [BH_PARENT, CT_PARENT, amberlyCo, unionWrongSt],
    contacts: [],
  });
  assert.equal(rec.proposals.length, 2);
  assert.ok(rec.proposals.every((p) => p.category === 'CREATE_ACCOUNT'));
  assert.ok(rec.proposals[0].related_accounts.length >= 1);
});

test('Divested CHOW orphan (Sandusky) preserves Bellhaven account and links existing successor', () => {
  const oldSandusky = makeAcc({
    account_id: 'ACC_BH_SAND',
    name: 'Bellhaven of Sandusky',
    parent_id: 'PARENT_BH',
    billing_street: '2715 Columbus Ave',
    billing_city: 'Sandusky',
    billing_state: 'OH',
    billing_zip: '44870',
    lifetime_revenue: 130000,
    outstanding_ar: 5200,
  });
  const newMillstone = makeAcc({
    account_id: 'ACC_MS_SAND',
    name: 'Millstone Care of Sandusky',
    parent_id: 'PARENT_CT',
    parent_name: 'Millstone Health Partners (Parent Account)',
    billing_street: '2715 Columbus Ave',
    billing_city: 'Sandusky',
    billing_state: 'OH',
    billing_zip: '44870',
  });

  const rec = reconcile({
    locations: [],
    accounts: [BH_PARENT, CT_PARENT, oldSandusky, newMillstone],
    contacts: [],
  });
  assert.equal(rec.proposals.length, 1);
  assert.equal(rec.proposals[0].category, 'ORPHAN_CHOW_DIVESTITURE');
  assert.equal(rec.proposals[0].operations[0].payload.chow_current_account, 'ACC_MS_SAND');
  assert.equal('parent_id' in rec.proposals[0].operations[0].payload, false);
});

test('StateStore idempotency: rejected and approved proposals are never re-proposed on re-run', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-store-'));
  const store = new StateStore(path.join(tmpDir, 'store.json'));

  const loc = makeLoc({ name: 'Bellhaven at Sycamore Ridge' });
  const acc = makeAcc({ name: 'Bellhaven of Sycamore Ridge' });
  const rec = reconcile({ locations: [loc], accounts: [BH_PARENT, acc], contacts: [], reconcileContacts: false });
  const scrapeResult = { pages_crawled: ['/'], location_count: 1 };

  const run1 = store.recordSyncRun({ scrapeResult, reconciliation: rec });
  assert.equal(run1.runSummary.new_proposals, 1);

  const fp = rec.proposals[0].fingerprint;
  store.recordDecision(fp, { status: 'rejected', reviewer_note: 'Keep legacy spelling' });

  const run2 = store.recordSyncRun({ scrapeResult, reconciliation: rec });
  assert.equal(run2.runSummary.new_proposals, 0);
  assert.equal(run2.runSummary.skipped_already_decided, 1);
  assert.equal(run2.state.proposals[fp].status, 'rejected');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Circuit breaker halts orphan detection when skipOrphans is true', () => {
  const orphanAcc = makeAcc({
    account_id: 'ACC_ORPHAN',
    name: 'Bellhaven of Coldwater',
    parent_id: 'PARENT_BH',
  });
  const recTripped = reconcile({
    locations: [],
    accounts: [BH_PARENT, orphanAcc],
    contacts: [],
    skipOrphans: true,
  });
  assert.equal(recTripped.orphans_skipped_by_circuit_breaker, true);
  assert.equal(recTripped.proposals.length, 0);

  const recNormal = reconcile({
    locations: [],
    accounts: [BH_PARENT, orphanAcc],
    contacts: [],
    skipOrphans: false,
  });
  assert.equal(recNormal.proposals.length, 1);
  assert.equal(recNormal.proposals[0].category, 'ORPHAN_MISSING_FROM_SITE');
});

test('Administrator contact reconciliation catches leadership turnover and is clean after approval', async () => {
  const loc = makeLoc({
    name: 'Bellhaven of Saline',
    administrator: 'Dale Green',
    phone: '(614) 868-2766',
  });
  const acc = makeAcc({
    account_id: 'ACC_SALINE',
    name: 'Bellhaven of Saline',
    parent_id: 'PARENT_BH',
  });
  const oldAdmin = {
    contact_id: 'CON_OLD',
    account_id: 'ACC_SALINE',
    name: 'Carla Castellano',
    title: 'Administrator',
    email: '',
    phone: '',
    is_active: true,
  };

  const rec = reconcile({ locations: [loc], accounts: [BH_PARENT, acc], contacts: [oldAdmin] });
  assert.equal(rec.clean_matches.length, 1);
  assert.equal(rec.proposals.length, 1);
  const prop = rec.proposals[0];
  assert.equal(prop.category, 'SYNC_ADMINISTRATOR');
  assert.equal(prop.operations.length, 2);
  assert.equal(prop.operations[0].type, 'PATCH_CONTACT');
  assert.equal(prop.operations[0].payload.is_active, false);
  assert.equal(prop.operations[1].type, 'CREATE_CONTACT');
  assert.equal(prop.operations[1].payload.name, 'Dale Green');

  const contactsDb = [oldAdmin];
  const mockCrm = {
    updateContact: async (id, payload) => {
      const target = contactsDb.find((c) => c.contact_id === id);
      Object.assign(target, payload);
      return target;
    },
    createContact: async (payload) => {
      const created = { contact_id: 'CON_NEW', ...payload };
      contactsDb.push(created);
      return created;
    },
  };

  await applyProposal(prop, mockCrm);
  assert.equal(oldAdmin.is_active, false);
  assert.equal(contactsDb.length, 2);

  const recAfter = reconcile({ locations: [loc], accounts: [BH_PARENT, acc], contacts: contactsDb });
  assert.equal(recAfter.proposals.length, 0);
  assert.equal(recAfter.clean_matches.length, 1);
});
