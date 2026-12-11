import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { applyProposal } from './apply.js';
import { getConfig, ROOT_DIR } from './config.js';
import { CrmClient } from './crmClient.js';
import { StateStore } from './store.js';
import { runSyncPipeline } from './sync.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function serveStatic(res, urlPath) {
  const safePath = urlPath === '/' ? '/index.html' : urlPath;
  const fullPath = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(fullPath).pipe(res);
}

export function createReviewServer(config = getConfig()) {
  const store = new StateStore(config.storePath);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/api/state') {
        const state = store.load();
        const proposals = Object.values(state.proposals);
        return sendJson(res, 200, {
          crm_browser_url: config.crmBrowserBaseUrl,
          website_url: config.baseUrl,
          last_sync: state.last_sync,
          scrape_health: state.scrape_health || null,
          sync_history: state.sync_history,
          bellhaven_parent: state.bellhaven_parent,
          stats: state.stats,
          clean_matches: state.clean_matches,
          proposals,
          audit_log: state.audit_log,
        });
      }

      if (req.method === 'POST' && pathname === '/api/sync') {
        const { runSummary } = await runSyncPipeline(config);
        return sendJson(res, 200, { ok: true, run_summary: runSummary });
      }

      const decisionMatch = pathname.match(/^\/api\/proposals\/([a-f0-9]+)\/(approve|reject)$/);
      if (req.method === 'POST' && decisionMatch) {
        const [, fingerprint, action] = decisionMatch;
        const body = await readJsonBody(req);
        const reviewerNote = String(body.reviewer_note || '').trim();

        const currentState = store.load();
        const proposal = currentState.proposals[fingerprint];
        if (!proposal) {
          return sendJson(res, 404, { error: `Proposal ${fingerprint} not found` });
        }
        if (proposal.status !== 'pending') {
          return sendJson(res, 409, { error: `Proposal ${fingerprint} is already ${proposal.status}` });
        }

        if (action === 'reject') {
          const updated = store.recordDecision(fingerprint, {
            status: 'rejected',
            reviewer_note: reviewerNote,
            api_results: null,
          });
          return sendJson(res, 200, { ok: true, proposal: updated });
        }

        // Action === 'approve': write to CRM via API, then record approval
        const crm = new CrmClient({
          apiBaseUrl: config.apiBaseUrl,
          apiToken: config.apiToken,
        });
        const apiResults = await applyProposal(proposal, crm, { reviewerNote });
        const updated = store.recordDecision(fingerprint, {
          status: 'approved',
          reviewer_note: reviewerNote,
          api_results: apiResults,
        });
        return sendJson(res, 200, { ok: true, proposal: updated, api_results: apiResults });
      }

      if (req.method === 'GET') {
        return serveStatic(res, pathname);
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      console.error('[server error]', err);
      return sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const config = getConfig();
  const server = createReviewServer(config);
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`Bellhaven CRM Review App running at http://localhost:${config.port}`);
    console.log(`CRM Browser: ${config.crmBrowserBaseUrl}`);
    console.log(`State store: ${config.storePath}`);
  });
}
