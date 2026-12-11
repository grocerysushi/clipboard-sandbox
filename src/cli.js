import { getConfig } from './config.js';
import { listOperatorAdapters } from './scraper.js';
import { StateStore } from './store.js';
import { runSyncPipeline } from './sync.js';

const cmd = process.argv[2] || 'sync';
const args = process.argv.slice(3);
const operatorFlag = args.find((a) => a.startsWith('--operator='));
const operatorId = operatorFlag ? operatorFlag.split('=')[1] : 'bellhaven';
const forceOrphans = args.includes('--force-orphans');
const config = getConfig();

async function main() {
  if (cmd === 'sync') {
    console.log(`Starting CRM sync (operator=${operatorId}) against ${config.baseUrl}...`);
    const { runSummary, reconciliation, scrapeHealth } = await runSyncPipeline(config, {
      operatorId,
      forceOrphans,
    });
    if (scrapeHealth?.tripped) {
      console.warn(`\n[CIRCUIT BREAKER TRIPPED] ${scrapeHealth.reason}`);
    }
    console.log('\nSync complete (READ-ONLY — nothing written to CRM without approval):');
    console.table([runSummary]);
    console.log('\nProposals by category:');
    console.table(
      Object.entries(reconciliation.stats.by_category).map(([category, count]) => ({
        category,
        count,
      }))
    );
    console.log(`\nState saved to ${config.storePath}`);
    console.log(`Run "npm run review" to open the local review app on http://localhost:${config.port}`);
  } else if (cmd === 'operators') {
    console.table(listOperatorAdapters());
  } else if (cmd === 'status') {
    const store = new StateStore(config.storePath);
    const state = store.load();
    const list = Object.values(state.proposals);
    const counts = list.reduce(
      (acc, p) => {
        acc[p.status] = (acc[p.status] || 0) + 1;
        return acc;
      },
      { pending: 0, approved: 0, rejected: 0, superseded: 0 }
    );
    console.log('Last sync:', state.last_sync || 'Never');
    console.log('Scrape health:', state.scrape_health || 'N/A');
    console.log('Proposal queue counts:', counts);
  } else {
    console.error(`Unknown command "${cmd}". Usage: node src/cli.js [sync|status|operators] [--operator=bellhaven] [--force-orphans]`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
