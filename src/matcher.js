import crypto from 'node:crypto';
import {
  extractStreetNumber,
  isPoBox,
  nameSimilarity,
  normalizeAddressKey,
  normalizeCity,
  normalizeFacilityName,
  normalizePersonName,
  normalizePhone,
  normalizeState,
  normalizeStreet,
  normalizeZip,
} from './normalize.js';

function isParentAccount(acc) {
  return !acc.parent_id && /\(parent account\)/i.test(acc.name || '');
}

function makeFingerprint(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

function formatMoney(n) {
  return `$${Number(n || 0).toLocaleString('en-US')}`;
}

function contactsFor(contactsByAccount, accountId) {
  return contactsByAccount.get(accountId) || [];
}

function hasMatchingAdmin(contacts, websiteAdmin) {
  if (!websiteAdmin) return false;
  const target = normalizePersonName(websiteAdmin);
  return contacts.some((c) => normalizePersonName(c.name) === target);
}

function buildAccountSnapshot(acc, contacts = []) {
  return {
    account_id: acc.account_id,
    name: acc.name,
    parent_id: acc.parent_id || '',
    parent_name: acc.parent_name || '',
    billing_street: acc.billing_street || '',
    billing_city: acc.billing_city || '',
    billing_state: acc.billing_state || '',
    billing_zip: acc.billing_zip || '',
    care_type: acc.care_type || '',
    status: acc.status || '',
    phone: acc.phone || '',
    lifetime_revenue: Number(acc.lifetime_revenue || 0),
    outstanding_ar: Number(acc.outstanding_ar || 0),
    chow_current_account: acc.chow_current_account || '',
    duplicate_of_account: acc.duplicate_of_account || '',
    note: acc.note || '',
    contacts: contacts.map((c) => ({ name: c.name, title: c.title || '' })),
  };
}

function rankDuplicateCandidates(candidates, loc, bellhavenParentId, contactsByAccount) {
  const locPhone = normalizePhone(loc.phone);
  return [...candidates].sort((a, b) => {
    const aHasMoney = (a.lifetime_revenue > 0 || a.outstanding_ar > 0) ? 1 : 0;
    const bHasMoney = (b.lifetime_revenue > 0 || b.outstanding_ar > 0) ? 1 : 0;
    if (bHasMoney !== aHasMoney) return bHasMoney - aHasMoney;

    const aUnderBh = a.parent_id === bellhavenParentId ? 1 : 0;
    const bUnderBh = b.parent_id === bellhavenParentId ? 1 : 0;
    if (bUnderBh !== aUnderBh) return bUnderBh - aUnderBh;

    const aContacts = contactsFor(contactsByAccount, a.account_id);
    const bContacts = contactsFor(contactsByAccount, b.account_id);
    const aAdmin = hasMatchingAdmin(aContacts, loc.administrator) ? 1 : 0;
    const bAdmin = hasMatchingAdmin(bContacts, loc.administrator) ? 1 : 0;
    if (bAdmin !== aAdmin) return bAdmin - aAdmin;

    const aPhone = locPhone && normalizePhone(a.phone) === locPhone ? 1 : 0;
    const bPhone = locPhone && normalizePhone(b.phone) === locPhone ? 1 : 0;
    if (bPhone !== aPhone) return bPhone - aPhone;

    if (bContacts.length !== aContacts.length) return bContacts.length - aContacts.length;

    const aSim = nameSimilarity(a.name, loc.name);
    const bSim = nameSimilarity(b.name, loc.name);
    if (bSim !== aSim) return bSim - aSim;

    const aExactStreet = a.billing_street === loc.street ? 1 : 0;
    const bExactStreet = b.billing_street === loc.street ? 1 : 0;
    if (bExactStreet !== aExactStreet) return bExactStreet - aExactStreet;

    return a.account_id.localeCompare(b.account_id);
  });
}

function findNearMisses(loc, candidateAccounts) {
  const misses = [];
  const locCity = normalizeCity(loc.city);
  const locState = normalizeState(loc.state);
  const locStreetNorm = normalizeStreet(loc.street);

  for (const acc of candidateAccounts) {
    const sim = nameSimilarity(acc.name, loc.name);
    const sameCityState =
      normalizeCity(acc.billing_city) === locCity && normalizeState(acc.billing_state) === locState;

    if (sim >= 0.65 || (sameCityState && sim >= 0.35)) {
      const reasons = [];
      if (!sameCityState) {
        reasons.push(
          `Different location (${acc.billing_city}, ${acc.billing_state} vs ${loc.city}, ${loc.state})`
        );
      } else if (normalizeStreet(acc.billing_street) !== locStreetNorm) {
        reasons.push(`Different street address ("${acc.billing_street}" vs "${loc.street}")`);
      }
      if (acc.parent_name) {
        reasons.push(`Owned by ${acc.parent_name}`);
      }
      misses.push({
        account_id: acc.account_id,
        name: acc.name,
        address: `${acc.billing_street}, ${acc.billing_city}, ${acc.billing_state} ${acc.billing_zip}`.trim(),
        parent_name: acc.parent_name || 'None',
        name_similarity: sim,
        rejection_reason: reasons.join('; '),
      });
    }
  }
  return misses.sort((a, b) => b.name_similarity - a.name_similarity).slice(0, 3);
}

function buildEvidenceSignals(loc, acc, contacts, matchMethod) {
  const signals = [];
  const locAddr = `${loc.street}, ${loc.city}, ${loc.state} ${loc.zip}`;
  const crmAddr = `${acc.billing_street}, ${acc.billing_city}, ${acc.billing_state} ${acc.billing_zip}`;

  if (matchMethod === 'exact_address') {
    signals.push(`Exact normalized address match ("${crmAddr}" ↔ "${locAddr}")`);
  } else if (matchMethod === 'po_box_name_city') {
    signals.push(`Matched via Name + City/State (CRM has PO Box "${acc.billing_street}")`);
  } else if (matchMethod === 'street_number_name_city') {
    signals.push(`Matched via Street Number + City/State + Name similarity`);
  }

  const sim = nameSimilarity(acc.name, loc.name);
  if (acc.name === loc.name) {
    signals.push(`Exact facility name match ("${loc.name}")`);
  } else if (normalizeFacilityName(acc.name) === normalizeFacilityName(loc.name)) {
    signals.push(`Equivalent facility name with minor formatting difference (similarity ${(sim * 100).toFixed(0)}%)`);
  } else {
    signals.push(`Facility name differs ("${acc.name}" → "${loc.name}", similarity ${(sim * 100).toFixed(0)}%)`);
  }

  if (hasMatchingAdmin(contacts, loc.administrator)) {
    signals.push(`Administrator contact confirmed: ${loc.administrator}`);
  } else if (loc.administrator) {
    const crmAdmins = contacts.filter((c) => /admin/i.test(c.title || '')).map((c) => c.name);
    if (crmAdmins.length > 0) {
      signals.push(`Website administrator "${loc.administrator}" (CRM lists: ${crmAdmins.join(', ')})`);
    }
  }

  if (loc.phone && normalizePhone(acc.phone) === normalizePhone(loc.phone)) {
    signals.push(`Phone number confirmed: ${loc.phone}`);
  }

  if (loc.discovered_on && loc.discovered_on.includes('/') && !loc.discovered_on.some((p) => p.startsWith('/communities'))) {
    signals.push('Discovered via homepage announcement banner (not yet in paginated /communities list)');
  }

  return signals;
}

export function reconcile({
  locations,
  accounts,
  contacts = [],
  parentPattern = /bellhaven/i,
  skipOrphans = false,
  reconcileContacts = true,
}) {
  const bellhavenParent = accounts.find(
    (a) => isParentAccount(a) && parentPattern.test(a.name || '')
  );
  if (!bellhavenParent) {
    throw new Error(`Could not locate operator Parent Account matching ${parentPattern} in CRM accounts.`);
  }

  const contactsByAccount = new Map();
  for (const c of contacts) {
    if (!contactsByAccount.has(c.account_id)) contactsByAccount.set(c.account_id, []);
    contactsByAccount.get(c.account_id).push(c);
  }

  // Active facility accounts eligible for live matching.
  // Exclude parent accounts, Inactive accounts, already-marked duplicates,
  // and historical CHOW accounts (whose chow_current_account already points to the active successor).
  const activeFacilities = accounts.filter(
    (a) =>
      !isParentAccount(a) &&
      a.status !== 'Inactive' &&
      !a.duplicate_of_account &&
      !a.chow_current_account
  );

  // Index active facilities by normalized physical address
  const byAddressKey = new Map();
  for (const acc of activeFacilities) {
    const key = normalizeAddressKey(acc.billing_street, acc.billing_city, acc.billing_state);
    if (!key) continue;
    if (!byAddressKey.has(key)) byAddressKey.set(key, []);
    byAddressKey.get(key).push(acc);
  }

  const matchedAccountIds = new Set();
  const cleanMatches = [];
  const proposals = [];

  for (const loc of locations) {
    const addrKey = normalizeAddressKey(loc.street, loc.city, loc.state);
    let matches = addrKey ? [...(byAddressKey.get(addrKey) || [])] : [];
    let matchMethod = matches.length > 0 ? 'exact_address' : null;

    // Fallback Stage 2: PO Box or empty street in same city + state with very strong name/admin/phone match
    if (matches.length === 0) {
      const locCity = normalizeCity(loc.city);
      const locState = normalizeState(loc.state);
      const locPhone = normalizePhone(loc.phone);

      const poMatches = activeFacilities.filter((acc) => {
        if (normalizeCity(acc.billing_city) !== locCity || normalizeState(acc.billing_state) !== locState) {
          return false;
        }
        if (!isPoBox(acc.billing_street) && acc.billing_street.trim() !== '') return false;
        const sim = nameSimilarity(acc.name, loc.name);
        const accContacts = contactsFor(contactsByAccount, acc.account_id);
        const adminOk = hasMatchingAdmin(accContacts, loc.administrator);
        const phoneOk = locPhone && normalizePhone(acc.phone) === locPhone;
        return sim >= 0.85 || (sim >= 0.65 && (adminOk || phoneOk));
      });

      if (poMatches.length > 0) {
        matches = poMatches;
        matchMethod = 'po_box_name_city';
      }
    }

    // Fallback Stage 3: Same street number + city + state + strong name similarity (minor street typos)
    if (matches.length === 0) {
      const locNum = extractStreetNumber(loc.street);
      const locCity = normalizeCity(loc.city);
      const locState = normalizeState(loc.state);
      if (locNum) {
        const fuzzyStreetMatches = activeFacilities.filter((acc) => {
          if (normalizeCity(acc.billing_city) !== locCity || normalizeState(acc.billing_state) !== locState) {
            return false;
          }
          if (extractStreetNumber(acc.billing_street) !== locNum) return false;
          return nameSimilarity(acc.name, loc.name) >= 0.78;
        });
        if (fuzzyStreetMatches.length > 0) {
          matches = fuzzyStreetMatches;
          matchMethod = 'street_number_name_city';
        }
      }
    }

    // CASE 1: No CRM account found -> CREATE_ACCOUNT
    if (matches.length === 0) {
      const nearMisses = findNearMisses(loc, activeFacilities);
      const payload = {
        name: loc.name,
        parent_id: bellhavenParent.account_id,
        billing_street: loc.street,
        billing_city: loc.city,
        billing_state: loc.state,
        billing_zip: loc.zip,
        care_type: loc.care_type,
        status: 'Active',
        phone: loc.phone,
        note: `Created from Bellhaven website directory (${loc.url}). Care offerings: ${loc.care_offerings.join(', ')}.`,
      };

      const signals = [
        `No active CRM account found at ${loc.street}, ${loc.city}, ${loc.state} ${loc.zip}`,
        `Listed on Bellhaven website (${loc.url}) with care offerings: ${loc.care_offerings.join(', ')}`,
      ];
      if (nearMisses.length > 0) {
        for (const nm of nearMisses) {
          signals.push(`Rejected near-miss "${nm.name}" (${nm.account_id}): ${nm.rejection_reason}`);
        }
      }

      proposals.push({
        fingerprint: makeFingerprint(['CREATE_ACCOUNT', loc.slug, normalizeAddressKey(loc.street, loc.city, loc.state)]),
        category: 'CREATE_ACCOUNT',
        severity: 'high',
        confidence: 'High',
        title: `Create new account: ${loc.name}`,
        summary: `New Bellhaven location in ${loc.city}, ${loc.state} not yet in CRM.`,
        location: loc,
        target_account: null,
        related_accounts: nearMisses,
        evidence: signals,
        chow_check: { applicable: false, triggered: false, reason: 'New account creation.' },
        field_diffs: Object.entries(payload)
          .filter(([k]) => k !== 'note')
          .map(([field, next]) => ({ field, before: '', after: next })),
        operations: [{ type: 'CREATE_ACCOUNT', payload }],
      });
      continue;
    }

    // Track all matched accounts so they are not flagged as orphans
    for (const m of matches) matchedAccountIds.add(m.account_id);

    // Rank candidates to choose the single surviving account
    const ranked = rankDuplicateCandidates(matches, loc, bellhavenParent.account_id, contactsByAccount);
    const survivor = ranked[0];
    const duplicates = ranked.slice(1);
    const survivorContacts = contactsFor(contactsByAccount, survivor.account_id);

    // CASE 2: Duplicate losing accounts -> MARK_DUPLICATE
    for (const dup of duplicates) {
      const dupContacts = contactsFor(contactsByAccount, dup.account_id);
      const dupSignals = [
        `Shares exact physical address with surviving account "${survivor.name}" (${survivor.account_id})`,
        `Survivor selected over "${dup.name}" (${dup.account_id}) based on parent ownership, contact/phone match, and billing history`,
      ];
      if (dup.parent_id && dup.parent_id !== bellhavenParent.account_id) {
        dupSignals.push(`Legacy pre-acquisition record still filed under "${dup.parent_name}"`);
      }
      if (dup.lifetime_revenue > 0 || dup.outstanding_ar > 0) {
        dupSignals.push(
          `WARNING: Duplicate has billing figures (Revenue ${formatMoney(dup.lifetime_revenue)}, AR ${formatMoney(dup.outstanding_ar)}) — verify before approving.`
        );
      }

      const dupPayload = {
        status: 'Inactive',
        duplicate_of_account: survivor.account_id,
        note: `Marked Inactive as duplicate of ${survivor.name} (${survivor.account_id}) at ${loc.street}, ${loc.city}, ${loc.state} ${loc.zip}.`,
      };

      proposals.push({
        fingerprint: makeFingerprint(['MARK_DUPLICATE', dup.account_id, survivor.account_id]),
        category: 'MARK_DUPLICATE',
        severity: 'high',
        confidence: dup.lifetime_revenue > 0 || dup.outstanding_ar > 0 ? 'Medium' : 'High',
        title: `Mark duplicate Inactive: ${dup.name}`,
        summary: `Duplicate of "${survivor.name}" (${survivor.account_id}) at ${loc.street}, ${loc.city}, ${loc.state}.`,
        location: loc,
        target_account: buildAccountSnapshot(dup, dupContacts),
        surviving_account: buildAccountSnapshot(survivor, survivorContacts),
        evidence: dupSignals,
        chow_check: {
          applicable: false,
          triggered: false,
          reason: `Duplicate deactivation (Revenue: ${formatMoney(dup.lifetime_revenue)}, AR: ${formatMoney(dup.outstanding_ar)}).`,
        },
        field_diffs: [
          { field: 'status', before: dup.status, after: 'Inactive' },
          { field: 'duplicate_of_account', before: dup.duplicate_of_account || '', after: survivor.account_id },
        ],
        operations: [{ type: 'PATCH_ACCOUNT', account_id: dup.account_id, payload: dupPayload }],
      });
    }

    // Now evaluate the surviving account against the Bellhaven website record
    const wrongParent = survivor.parent_id !== bellhavenParent.account_id;
    const rev = Number(survivor.lifetime_revenue || 0);
    const ar = Number(survivor.outstanding_ar || 0);
    const chowRequired = wrongParent && rev > 0 && ar > 0;
    const baseSignals = buildEvidenceSignals(loc, survivor, survivorContacts, matchMethod);

    // Reconcile Administrator contact against /api/v1/contacts (leadership turnover & missing admin)
    if (reconcileContacts && !chowRequired && loc.administrator) {
      const targetAdminNorm = normalizePersonName(loc.administrator);
      const activeContacts = survivorContacts.filter((c) => c.is_active !== false);
      const activeAdmins = activeContacts.filter((c) => /administrator/i.test(c.title || ''));
      const alreadyActiveMatch = activeContacts.some(
        (c) => normalizePersonName(c.name) === targetAdminNorm
      );

      if (!alreadyActiveMatch) {
        const inactiveMatch = survivorContacts.find(
          (c) => c.is_active === false && normalizePersonName(c.name) === targetAdminNorm
        );
        const outgoingAdmins = activeAdmins.filter(
          (c) => normalizePersonName(c.name) !== targetAdminNorm
        );
        const isTurnover = outgoingAdmins.length > 0;

        const ops = [];
        const contactDiffs = [];
        const contactSignals = [
          `Bellhaven website lists Administrator: "${loc.administrator}" (${loc.url})`,
        ];

        for (const oldAdmin of outgoingAdmins) {
          ops.push({
            type: 'PATCH_CONTACT',
            contact_id: oldAdmin.contact_id,
            account_id: survivor.account_id,
            payload: { is_active: false },
          });
          contactDiffs.push({
            field: `contact.${oldAdmin.contact_id} (${oldAdmin.name})`,
            before: 'Administrator (Active)',
            after: 'Inactive (departed)',
          });
          contactSignals.push(
            `CRM currently lists outgoing Administrator "${oldAdmin.name}" (${oldAdmin.contact_id}) — deactivate to prevent outreach to departed leader`
          );
        }

        if (inactiveMatch) {
          ops.push({
            type: 'PATCH_CONTACT',
            contact_id: inactiveMatch.contact_id,
            account_id: survivor.account_id,
            payload: { is_active: true, title: 'Administrator', phone: loc.phone || inactiveMatch.phone || '' },
          });
          contactDiffs.push({
            field: `contact.${inactiveMatch.contact_id} (${inactiveMatch.name})`,
            before: 'Inactive',
            after: 'Administrator (Active)',
          });
        } else {
          ops.push({
            type: 'CREATE_CONTACT',
            payload: {
              account_id: survivor.account_id,
              name: loc.administrator,
              title: 'Administrator',
              email: '',
              phone: loc.phone || '',
              is_active: true,
            },
          });
          contactDiffs.push({
            field: 'new_contact',
            before: isTurnover ? outgoingAdmins.map((a) => a.name).join(', ') : '(no active Administrator)',
            after: `${loc.administrator} (Administrator)`,
          });
        }

        proposals.push({
          fingerprint: makeFingerprint([
            'SYNC_ADMINISTRATOR',
            survivor.account_id,
            targetAdminNorm,
            outgoingAdmins.map((a) => a.contact_id).sort(),
          ]),
          category: 'SYNC_ADMINISTRATOR',
          severity: isTurnover ? 'medium' : 'low',
          confidence: 'High',
          title: isTurnover
            ? `Administrator turnover: ${loc.name}`
            : `Add Administrator contact: ${loc.name}`,
          summary: isTurnover
            ? `Replace outgoing Administrator ${outgoingAdmins.map((a) => a.name).join(', ')} with ${loc.administrator}.`
            : `No active Administrator in CRM — add ${loc.administrator} from website directory.`,
          location: loc,
          target_account: buildAccountSnapshot(survivor, survivorContacts),
          evidence: contactSignals,
          chow_check: {
            applicable: false,
            triggered: false,
            reason: 'Contact-level update; account parent unchanged.',
          },
          field_diffs: contactDiffs,
          operations: ops,
        });
      }
    }

    // CASE 3: Wrong parent + Revenue > 0 AND Outstanding AR > 0 -> CHOW_TRANSFER (Mandatory SOP!)
    if (chowRequired) {
      const createPayload = {
        name: loc.name,
        parent_id: bellhavenParent.account_id,
        billing_street: loc.street,
        billing_city: loc.city,
        billing_state: loc.state,
        billing_zip: loc.zip,
        care_type: loc.care_type || survivor.care_type,
        status: 'Active',
        phone: loc.phone || survivor.phone,
        note: `Created under Bellhaven Senior Living via CHOW SOP. Prior account ${survivor.account_id} (${survivor.parent_name || 'No Parent'}) preserved for outstanding AR collection.`,
      };

      const oldPatchPayload = {
        // chow_current_account is populated dynamically at approval time with the newly created account_id
        chow_current_account: '__NEW_ACCOUNT_ID__',
        note: `CHOW to Bellhaven Senior Living: parent preserved because lifetime_revenue (${formatMoney(rev)}) > 0 and outstanding_ar (${formatMoney(ar)}) > 0. Current operating account linked in chow_current_account.`,
      };

      proposals.push({
        fingerprint: makeFingerprint(['CHOW_TRANSFER', survivor.account_id, bellhavenParent.account_id]),
        category: 'CHOW_TRANSFER',
        severity: 'critical',
        confidence: 'High',
        title: `CHOW Transfer: ${loc.name}`,
        summary: `Revenue (${formatMoney(rev)}) & Outstanding AR (${formatMoney(ar)}) > $0 — preserve old parent, create new Bellhaven account, and link chow_current_account.`,
        location: loc,
        target_account: buildAccountSnapshot(survivor, survivorContacts),
        evidence: [
          ...baseSignals,
          `Current parent is "${survivor.parent_name || 'None'}" — must move to Bellhaven Senior Living`,
          `CHOW SOP TRIGGERED: Lifetime Revenue = ${formatMoney(rev)} AND Outstanding AR = ${formatMoney(ar)} (> $0)`,
          'SOP Action: Leave old account & parent untouched for AR collection; create new account under Bellhaven; set chow_current_account on old account to new ID.',
        ],
        chow_check: {
          applicable: true,
          triggered: true,
          lifetime_revenue: rev,
          outstanding_ar: ar,
          reason: `Revenue (${formatMoney(rev)}) > $0 AND Outstanding AR (${formatMoney(ar)}) > $0 → CHOW SOP required.`,
        },
        field_diffs: [
          { field: 'old.parent_id', before: survivor.parent_name || '(none)', after: `${survivor.parent_name || '(none)'} (PRESERVED)` },
          { field: 'old.chow_current_account', before: '', after: '<new Bellhaven account_id>' },
          { field: 'new.parent_id', before: '', after: bellhavenParent.name },
          { field: 'new.name', before: '', after: loc.name },
          { field: 'new.billing_address', before: '', after: `${loc.street}, ${loc.city}, ${loc.state} ${loc.zip}` },
        ],
        operations: [
          { type: 'CREATE_ACCOUNT', payload: createPayload },
          { type: 'PATCH_OLD_CHOW', account_id: survivor.account_id, payload: oldPatchPayload },
        ],
      });
      continue;
    }

    // Compute field diffs for direct updates / direct re-parenting
    const patch = {};
    const diffs = [];

    if (wrongParent) {
      patch.parent_id = bellhavenParent.account_id;
      diffs.push({
        field: 'parent_id',
        before: survivor.parent_name || '(none)',
        after: bellhavenParent.name,
      });
    }

    const nameDiffers = survivor.name !== loc.name;
    const sim = nameSimilarity(survivor.name, loc.name);
    const isMajorRebrand = nameDiffers && sim < 0.72;
    const isMinorNameDiff = nameDiffers && sim >= 0.72;

    if (nameDiffers) {
      patch.name = loc.name;
      diffs.push({ field: 'name', before: survivor.name, after: loc.name });
    }

    const streetNeedsFix =
      isPoBox(survivor.billing_street) ||
      !survivor.billing_street ||
      normalizeStreet(survivor.billing_street) !== normalizeStreet(loc.street);

    if (streetNeedsFix) {
      patch.billing_street = loc.street;
      diffs.push({ field: 'billing_street', before: survivor.billing_street, after: loc.street });
    }

    if (normalizeZip(survivor.billing_zip) !== normalizeZip(loc.zip)) {
      patch.billing_zip = loc.zip;
      diffs.push({ field: 'billing_zip', before: survivor.billing_zip, after: loc.zip });
    }

    if (loc.care_type && survivor.care_type && survivor.care_type !== loc.care_type) {
      patch.care_type = loc.care_type;
      diffs.push({ field: 'care_type', before: survivor.care_type, after: loc.care_type });
    }

    // CASE 4: Wrong/Missing parent with AR == 0 or Revenue == 0 -> Direct REPARENT_ACCOUNT
    if (wrongParent) {
      const reasonParts = [`Re-parented from "${survivor.parent_name || 'None'}" to Bellhaven Senior Living.`];
      if (nameDiffers) reasonParts.push(`Updated name from "${survivor.name}" to "${loc.name}".`);
      reasonParts.push(
        `CHOW check passed for direct re-parent (Revenue ${formatMoney(rev)}, Outstanding AR ${formatMoney(ar)}).`
      );
      patch.note = reasonParts.join(' ');

      proposals.push({
        fingerprint: makeFingerprint(['REPARENT_ACCOUNT', survivor.account_id, patch]),
        category: 'REPARENT_ACCOUNT',
        severity: 'high',
        confidence: 'High',
        title: `Re-parent to Bellhaven: ${loc.name}`,
        summary: `Move from "${survivor.parent_name || 'No Parent'}" to Bellhaven Senior Living${nameDiffers ? ` & rename from "${survivor.name}"` : ''}.`,
        location: loc,
        target_account: buildAccountSnapshot(survivor, survivorContacts),
        evidence: [
          ...baseSignals,
          `Current parent is "${survivor.parent_name || 'None'}" → should be "${bellhavenParent.name}"`,
          `CHOW SOP check: Revenue = ${formatMoney(rev)}, Outstanding AR = ${formatMoney(ar)} → Direct re-parent allowed.`,
          ...(duplicates.length > 0
            ? [`Selected as surviving record among ${duplicates.length + 1} duplicate accounts at this address.`]
            : []),
        ],
        chow_check: {
          applicable: true,
          triggered: false,
          lifetime_revenue: rev,
          outstanding_ar: ar,
          reason:
            ar === 0
              ? `Outstanding AR is $0 (Revenue ${formatMoney(rev)}) → Direct re-parent permitted.`
              : `Lifetime revenue is $0 → Direct re-parent permitted.`,
        },
        field_diffs: diffs,
        operations: [{ type: 'PATCH_ACCOUNT', account_id: survivor.account_id, payload: patch }],
      });
      continue;
    }

    // CASE 5: Already under Bellhaven, but needs field updates (rebrand, PO Box, bad ZIP, or minor name cleanup)
    if (diffs.length > 0) {
      let category = 'UPDATE_FIELDS';
      let severity = 'medium';
      let titlePrefix = 'Update fields';
      let summary = '';

      if (isMajorRebrand) {
        severity = 'high';
        titlePrefix = 'Update rebranded name';
        summary = `Outdated pre-Bellhaven name "${survivor.name}" → "${loc.name}".`;
      } else if (streetNeedsFix || normalizeZip(survivor.billing_zip) !== normalizeZip(loc.zip)) {
        severity = 'high';
        titlePrefix = streetNeedsFix ? 'Fix PO Box / street address' : 'Fix ZIP code';
        summary = diffs.map((d) => `${d.field}: "${d.before}" → "${d.after}"`).join('; ');
      } else if (isMinorNameDiff) {
        category = 'MINOR_NAME_UPDATE';
        severity = 'low';
        titlePrefix = 'Standardize name formatting';
        summary = `Minor naming difference: "${survivor.name}" → "${loc.name}".`;
      }

      patch.note = `Updated from Bellhaven website directory (${loc.url}): ${diffs
        .map((d) => `${d.field} "${d.before}" -> "${d.after}"`)
        .join('; ')}.`;

      proposals.push({
        fingerprint: makeFingerprint([category, survivor.account_id, patch]),
        category,
        severity,
        confidence: 'High',
        title: `${titlePrefix}: ${loc.name}`,
        summary,
        location: loc,
        target_account: buildAccountSnapshot(survivor, survivorContacts),
        evidence: baseSignals,
        chow_check: {
          applicable: false,
          triggered: false,
          reason: 'Already under Bellhaven parent; no parent change.',
        },
        field_diffs: diffs,
        operations: [{ type: 'PATCH_ACCOUNT', account_id: survivor.account_id, payload: patch }],
      });
      continue;
    }

    // CASE 6: Clean Confident Match (no writes needed!)
    cleanMatches.push({
      location: loc,
      account: buildAccountSnapshot(survivor, survivorContacts),
      match_method: matchMethod,
      evidence: baseSignals,
      had_duplicates_cleaned: duplicates.length,
    });
  }

  // CASE 7: Orphan CRM accounts under operator parent that NO LONGER appear on the website
  // Halted automatically if the scrape-count circuit breaker tripped!
  const bellhavenChildren = skipOrphans
    ? []
    : accounts.filter(
        (a) =>
          a.parent_id === bellhavenParent.account_id &&
          a.status === 'Active' &&
          !a.duplicate_of_account &&
          !a.chow_current_account
      );

  for (const acc of bellhavenChildren) {
    if (matchedAccountIds.has(acc.account_id)) continue;

    const accContacts = contactsFor(contactsByAccount, acc.account_id);
    const addrKey = normalizeAddressKey(acc.billing_street, acc.billing_city, acc.billing_state);
    const otherAtSameAddr = addrKey
      ? (byAddressKey.get(addrKey) || []).filter(
          (o) => o.account_id !== acc.account_id && o.parent_id !== bellhavenParent.account_id
        )
      : [];

    const rev = Number(acc.lifetime_revenue || 0);
    const ar = Number(acc.outstanding_ar || 0);

    if (otherAtSameAddr.length > 0) {
      const acquiring = otherAtSameAddr[0];
      const chowPreserve = rev > 0 && ar > 0;
      const patch = chowPreserve
        ? {
            chow_current_account: acquiring.account_id,
            note: `Divested from Bellhaven Senior Living; facility now operates as "${acquiring.name}" under "${acquiring.parent_name || 'another operator'}" (${acquiring.account_id}). Preserved Active under Bellhaven per CHOW SOP due to lifetime_revenue (${formatMoney(rev)}) and outstanding_ar (${formatMoney(ar)}).`,
          }
        : {
            status: 'Inactive',
            chow_current_account: acquiring.account_id,
            note: `Divested from Bellhaven Senior Living; facility now operates as "${acquiring.name}" (${acquiring.account_id}). Marked Inactive (no outstanding AR).`,
          };

      const diffs = [
        ...(chowPreserve
          ? [{ field: 'parent_id / status', before: `${acc.parent_name} / Active`, after: 'PRESERVED (CHOW AR)' }]
          : [{ field: 'status', before: acc.status, after: 'Inactive' }]),
        { field: 'chow_current_account', before: acc.chow_current_account || '', after: acquiring.account_id },
      ];

      proposals.push({
        fingerprint: makeFingerprint(['ORPHAN_CHOW_DIVESTITURE', acc.account_id, acquiring.account_id, chowPreserve]),
        category: 'ORPHAN_CHOW_DIVESTITURE',
        severity: 'critical',
        confidence: 'High',
        title: `Divested facility (CHOW): ${acc.name}`,
        summary: `No longer on Bellhaven website; active successor "${acquiring.name}" (${acquiring.parent_name}) exists at exact same address.`,
        location: null,
        target_account: buildAccountSnapshot(acc, accContacts),
        surviving_account: buildAccountSnapshot(acquiring, contactsFor(contactsByAccount, acquiring.account_id)),
        evidence: [
          `Account is Active under Bellhaven Senior Living, but does not appear anywhere on the Bellhaven website`,
          `Exact address match found under another operator: "${acquiring.name}" (${acquiring.account_id}) under "${acquiring.parent_name || 'No Parent'}" at ${acquiring.billing_street}, ${acquiring.billing_city}, ${acquiring.billing_state}`,
          chowPreserve
            ? `CHOW SOP TRIGGERED: Revenue = ${formatMoney(rev)} AND Outstanding AR = ${formatMoney(ar)} (> $0) → Preserve Bellhaven account & link chow_current_account to ${acquiring.account_id}.`
            : `No outstanding AR (${formatMoney(ar)}) → Mark Inactive and link chow_current_account to ${acquiring.account_id}.`,
        ],
        chow_check: {
          applicable: true,
          triggered: chowPreserve,
          lifetime_revenue: rev,
          outstanding_ar: ar,
          reason: chowPreserve
            ? `Revenue (${formatMoney(rev)}) > $0 AND AR (${formatMoney(ar)}) > $0 → Preserve old account for AR collection; link chow_current_account to existing successor.`
            : `No outstanding AR → Mark Inactive and link successor.`,
        },
        field_diffs: diffs,
        operations: [{ type: 'PATCH_ACCOUNT', account_id: acc.account_id, payload: patch }],
      });
    } else {
      const patch = {
        status: 'Needs Review',
        note: `No longer listed on Bellhaven Senior Living website directory as of ${new Date().toISOString().slice(0, 10)}. No acquiring operator record found at ${acc.billing_street}, ${acc.billing_city}, ${acc.billing_state}. Flagged for sales/ops verification (possible closure or unrecorded divestiture).`,
      };

      proposals.push({
        fingerprint: makeFingerprint(['ORPHAN_MISSING_FROM_SITE', acc.account_id]),
        category: 'ORPHAN_MISSING_FROM_SITE',
        severity: 'medium',
        confidence: 'High',
        title: `Missing from website: ${acc.name}`,
        summary: `Active under Bellhaven in CRM, but absent from the Bellhaven website with no successor found.`,
        location: null,
        target_account: buildAccountSnapshot(acc, accContacts),
        evidence: [
          `Active CRM account under Bellhaven Senior Living (${acc.billing_street}, ${acc.billing_city}, ${acc.billing_state} ${acc.billing_zip})`,
          `Does not appear on Bellhaven's homepage or paginated /communities directory`,
          `No other CRM account exists at this address — flag as "Needs Review" rather than assuming closure vs divestiture`,
          `Billing history: Lifetime Revenue ${formatMoney(rev)}, Outstanding AR ${formatMoney(ar)}`,
        ],
        chow_check: {
          applicable: false,
          triggered: false,
          lifetime_revenue: rev,
          outstanding_ar: ar,
          reason: 'No parent move; flagging status to Needs Review.',
        },
        field_diffs: [{ field: 'status', before: acc.status, after: 'Needs Review' }],
        operations: [{ type: 'PATCH_ACCOUNT', account_id: acc.account_id, payload: patch }],
      });
    }
  }

  // Sort proposals by severity & category priority so critical CHOWs appear first
  const priority = {
    CHOW_TRANSFER: 1,
    ORPHAN_CHOW_DIVESTITURE: 2,
    REPARENT_ACCOUNT: 3,
    MARK_DUPLICATE: 4,
    CREATE_ACCOUNT: 5,
    UPDATE_FIELDS: 6,
    ORPHAN_MISSING_FROM_SITE: 7,
    SYNC_ADMINISTRATOR: 8,
    MINOR_NAME_UPDATE: 9,
  };
  proposals.sort((a, b) => (priority[a.category] || 99) - (priority[b.category] || 99) || a.title.localeCompare(b.title));

  return {
    bellhaven_parent: {
      account_id: bellhavenParent.account_id,
      name: bellhavenParent.name,
    },
    orphans_skipped_by_circuit_breaker: skipOrphans,
    stats: {
      website_locations: locations.length,
      crm_accounts_total: accounts.length,
      clean_matches: cleanMatches.length,
      proposals_generated: proposals.length,
      by_category: proposals.reduce((acc, p) => {
        acc[p.category] = (acc[p.category] || 0) + 1;
        return acc;
      }, {}),
    },
    clean_matches: cleanMatches,
    proposals,
  };
}
