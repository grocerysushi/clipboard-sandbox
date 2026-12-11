import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateScrapeHealth,
  listOperatorAdapters,
  parseCommunityDetailHtml,
  registerOperatorAdapter,
  scrapeBellhavenLocations,
  scrapeOperator,
} from '../src/scraper.js';

test('parseCommunityDetailHtml extracts structured fields and care badges', () => {
  const html = `
    <div class="wrap">
      <h1>Bellhaven Meadows of Findlay</h1>
      <dl class="detail">
        <dt>Address</dt><dd>1800 N Blanchard St<br>Findlay, OH 45840</dd>
        <dt>Care Offerings</dt><dd><span class="badge">Assisted Living</span><span class="badge">Memory Support</span></dd>
        <dt>Administrator</dt><dd>Sam Pruitt</dd>
        <dt>Phone</dt><dd>(231) 533-2969</dd>
      </dl>
    </div>
  `;
  const loc = parseCommunityDetailHtml(html, '/communities/bellhaven-meadows-of-findlay', 'https://example.test');
  assert.equal(loc.name, 'Bellhaven Meadows of Findlay');
  assert.equal(loc.street, '1800 N Blanchard St');
  assert.equal(loc.city, 'Findlay');
  assert.equal(loc.state, 'OH');
  assert.equal(loc.zip, '45840');
  assert.deepEqual(loc.care_offerings, ['Assisted Living', 'Memory Support']);
  assert.equal(loc.care_type, 'Assisted Living');
  assert.equal(loc.administrator, 'Sam Pruitt');
  assert.equal(loc.phone, '(231) 533-2969');
});

test('scrapeBellhavenLocations discovers communities linked only on homepage plus paginated directory', async () => {
  const pages = {
    'https://example.test/': `<a href="/communities">Dir</a><a href="/communities/findlay">Findlay</a>`,
    'https://example.test/about': `<p>About</p>`,
    'https://example.test/communities': `<a href="/communities/akron">Akron</a><a href="/communities?page=2">Next</a>`,
    'https://example.test/communities?page=2': `<a href="/communities/erie">Erie</a>`,
    'https://example.test/communities/findlay': `<h1>Bellhaven Meadows of Findlay</h1><dl><dt>Address</dt><dd>1800 N Blanchard St<br>Findlay, OH 45840</dd><dt>Care Offerings</dt><dd><span class="badge">Assisted Living</span></dd></dl>`,
    'https://example.test/communities/akron': `<h1>Bellhaven Terrace of Akron</h1><dl><dt>Address</dt><dd>55 Ridgewood Ave<br>Akron, OH 44313</dd><dt>Care Offerings</dt><dd><span class="badge">Assisted Living</span></dd></dl>`,
    'https://example.test/communities/erie': `<h1>Bellhaven Shores of Erie</h1><dl><dt>Address</dt><dd>4930 W Lake Rd<br>Erie, PA 16505</dd><dt>Care Offerings</dt><dd><span class="badge">Memory Support</span></dd></dl>`,
  };

  const mockFetch = async (url) => ({
    ok: Boolean(pages[url]),
    status: pages[url] ? 200 : 404,
    text: async () => pages[url] || '',
  });

  const res = await scrapeBellhavenLocations('https://example.test', mockFetch);
  assert.equal(res.location_count, 3);
  assert.deepEqual(
    res.locations.map((l) => l.slug),
    ['findlay', 'erie', 'akron']
  );
});

test('multi-operator adapter registry supports custom operator scrapers', async () => {
  registerOperatorAdapter({
    id: 'mock-operator',
    name: 'Mock Senior Care',
    parentPattern: /mock senior/i,
    async scrape() {
      return {
        operator_id: 'mock-operator',
        operator_name: 'Mock Senior Care',
        scraped_at: '2026-12-11T00:00:00.000Z',
        pages_crawled: ['/locations.json'],
        location_count: 1,
        locations: [],
      };
    },
  });

  const list = listOperatorAdapters();
  assert.ok(list.some((op) => op.id === 'bellhaven'));
  assert.ok(list.some((op) => op.id === 'mock-operator'));
  const result = await scrapeOperator('mock-operator', 'https://mock.test');
  assert.equal(result.operator_id, 'mock-operator');
  assert.equal(result.location_count, 1);
});

test('evaluateScrapeHealth trips circuit breaker on >20% drop or 0 locations', () => {
  const zeroCheck = evaluateScrapeHealth({ currentCount: 0, previousCount: 35 });
  assert.equal(zeroCheck.tripped, true);

  const dropCheck = evaluateScrapeHealth({ currentCount: 20, previousCount: 35, maxDropRatio: 0.2 });
  assert.equal(dropCheck.tripped, true);

  const healthyCheck = evaluateScrapeHealth({ currentCount: 34, previousCount: 35, maxDropRatio: 0.2 });
  assert.equal(healthyCheck.tripped, false);

  const forcedCheck = evaluateScrapeHealth({ currentCount: 20, previousCount: 35, forceOrphans: true });
  assert.equal(forcedCheck.tripped, false);
});
