import { getConfig } from './config.js';
import { StateStore } from './store.js';
import { runSyncPipeline } from './sync.js';

const cmd = process.argv[2] || 'sync';
const config = getConfig();

async function main() {
  if (cmd === 'sync') {
    console.log(`Starting Bellhaven CRM sync against ${config.baseUrl}...`);
    const { runSummary, reconciliation } = await runSyncPipeline(config);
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
    console.log('Proposal queue counts:', counts);
  } else {
    console.error(`Unknown command "${cmd}". Usage: node src/cli.js [sync|status]`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
