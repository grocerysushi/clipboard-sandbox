/**
 * Executes an approved proposal's operations against the CRM API.
 * Strictly invoked ONLY upon explicit human approval in the review app.
 */
export async function applyProposal(proposal, crmClient, { reviewerNote = '' } = {}) {
  const results = [];
  let createdAccountId = null;

  for (const op of proposal.operations) {
    if (op.type === 'CREATE_ACCOUNT') {
      const payload = { ...op.payload };
      if (reviewerNote) {
        payload.note = payload.note ? `${payload.note} | Reviewer: ${reviewerNote}` : reviewerNote;
      }
      const created = await crmClient.createAccount(payload);
      createdAccountId = created?.account_id || created?.data?.account_id || null;
      if (!createdAccountId) {
        throw new Error(`CREATE_ACCOUNT succeeded but did not return account_id: ${JSON.stringify(created)}`);
      }
      results.push({
        operation: 'CREATE_ACCOUNT',
        account_id: createdAccountId,
        response: created,
      });
    } else if (op.type === 'PATCH_OLD_CHOW') {
      if (!createdAccountId) {
        throw new Error('CHOW SOP invariant failed: cannot link chow_current_account before new account is created.');
      }
      const payload = {
        ...op.payload,
        chow_current_account: createdAccountId,
      };
      // Safety assertion: CHOW SOP forbids mutating parent_id on the old account!
      if ('parent_id' in payload) {
        throw new Error('CHOW SOP violation blocked: old account parent_id must never be changed.');
      }
      if (reviewerNote) {
        payload.note = payload.note ? `${payload.note} | Reviewer: ${reviewerNote}` : reviewerNote;
      }
      const updated = await crmClient.updateAccount(op.account_id, payload);
      results.push({
        operation: 'PATCH_OLD_CHOW',
        account_id: op.account_id,
        linked_to: createdAccountId,
        response: updated,
      });
    } else if (op.type === 'PATCH_ACCOUNT') {
      const payload = { ...op.payload };
      if (reviewerNote) {
        payload.note = payload.note ? `${payload.note} | Reviewer: ${reviewerNote}` : reviewerNote;
      }
      const updated = await crmClient.updateAccount(op.account_id, payload);
      results.push({
        operation: 'PATCH_ACCOUNT',
        account_id: op.account_id,
        response: updated,
      });
    } else if (op.type === 'PATCH_CONTACT') {
      const updated = await crmClient.updateContact(op.contact_id, { ...op.payload });
      results.push({
        operation: 'PATCH_CONTACT',
        contact_id: op.contact_id,
        account_id: op.account_id || updated?.account_id || null,
        response: updated,
      });
    } else if (op.type === 'CREATE_CONTACT') {
      const created = await crmClient.createContact({ ...op.payload });
      const createdContactId = created?.contact_id || created?.data?.contact_id || null;
      results.push({
        operation: 'CREATE_CONTACT',
        contact_id: createdContactId,
        account_id: op.payload.account_id || null,
        response: created,
      });
    } else {
      throw new Error(`Unknown operation type: ${op.type}`);
    }
  }

  return results;
}
