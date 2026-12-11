import { CrmClient } from './crmClient.js';
import { reconcile } from './matcher.js';
import { evaluateScrapeHealth, getOperatorAdapter, scrapeOperator } from './scraper.js';
import { StateStore } from './store.js';

export async function runSyncPipeline(
  config,
  { fetchImpl = fetch, operatorId = 'bellhaven', forceOrphans = false } = {}
) {
  const crm = new CrmClient({
    apiBaseUrl: config.apiBaseUrl,
    apiToken: config.apiToken,
    fetchImpl,
  });

  const adapter = getOperatorAdapter(operatorId);
  const store = new StateStore(config.storePath);
  const priorState = store.load();
  const previousCount =
    priorState.last_healthy_location_count ?? priorState.last_sync?.website_locations ?? null;

  const [scrapeResult, accounts, contacts] = await Promise.all([
    scrapeOperator(operatorId, config.baseUrl, fetchImpl),
    crm.listAllAccounts(),
    crm.listAllContacts(),
  ]);

  const scrapeHealth = evaluateScrapeHealth({
    currentCount: scrapeResult.location_count,
    previousCount,
    forceOrphans,
  });

  const reconciliation = reconcile({
    locations: scrapeResult.locations,
    accounts,
    contacts,
    parentPattern: adapter.parentPattern,
    skipOrphans: scrapeHealth.tripped,
  });

  const { state, runSummary } = store.recordSyncRun({
    scrapeResult,
    reconciliation,
    scrapeHealth,
  });

  return {
    scrapeResult,
    scrapeHealth,
    reconciliation,
    runSummary,
    state,
  };
}
