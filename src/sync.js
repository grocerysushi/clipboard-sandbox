import { CrmClient } from './crmClient.js';
import { reconcile } from './matcher.js';
import { scrapeBellhavenLocations } from './scraper.js';
import { StateStore } from './store.js';

export async function runSyncPipeline(config, { fetchImpl = fetch } = {}) {
  const crm = new CrmClient({
    apiBaseUrl: config.apiBaseUrl,
    apiToken: config.apiToken,
    fetchImpl,
  });

  const [scrapeResult, accounts, contacts] = await Promise.all([
    scrapeBellhavenLocations(config.baseUrl, fetchImpl),
    crm.listAllAccounts(),
    crm.listAllContacts(),
  ]);

  const reconciliation = reconcile({
    locations: scrapeResult.locations,
    accounts,
    contacts,
  });

  const store = new StateStore(config.storePath);
  const { state, runSummary } = store.recordSyncRun({ scrapeResult, reconciliation });

  return {
    scrapeResult,
    reconciliation,
    runSummary,
    state,
  };
}
