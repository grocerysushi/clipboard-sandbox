import { decodeHtml, mapCareOfferingsToCrmType } from './normalize.js';

export function extractLinks(html) {
  const links = [];
  for (const match of html.matchAll(/href=["']([^"']+)["']/gi)) {
    links.push(match[1].trim());
  }
  return links;
}

export function parseCommunityDetailHtml(html, urlPath, baseUrl = '') {
  const nameMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const name = nameMatch ? decodeHtml(nameMatch[1].replace(/<[^>]+>/g, '')) : '';

  const fields = {};
  for (const match of html.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) {
    const label = decodeHtml(match[1].replace(/<[^>]+>/g, '')).toLowerCase();
    fields[label] = match[2].trim();
  }

  const rawAddress = fields['address'] || '';
  const addrLines = rawAddress
    .split(/<br\s*\/?>/i)
    .map((line) => decodeHtml(line.replace(/<[^>]+>/g, '')))
    .filter(Boolean);

  const street = addrLines[0] || '';
  const cityStateZip = addrLines[1] || '';
  const cszMatch = cityStateZip.match(/^(.+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/);

  const city = cszMatch ? cszMatch[1].trim() : '';
  const state = cszMatch ? cszMatch[2].trim() : '';
  const zip = cszMatch ? cszMatch[3].trim() : '';

  const careOfferingsHtml = fields['care offerings'] || '';
  const careOfferings = [
    ...careOfferingsHtml.matchAll(/<span[^>]*class=["'][^"']*badge[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi),
  ]
    .map((m) => decodeHtml(m[1].replace(/<[^>]+>/g, '')))
    .filter(Boolean);

  const administrator = fields['administrator']
    ? decodeHtml(fields['administrator'].replace(/<[^>]+>/g, ''))
    : '';
  const phone = fields['phone'] ? decodeHtml(fields['phone'].replace(/<[^>]+>/g, '')) : '';

  const slug = urlPath.replace(/^\/communities\//, '').replace(/\/+$/, '');
  const fullUrl = baseUrl ? `${baseUrl.replace(/\/+$/, '')}${urlPath}` : urlPath;

  return {
    slug,
    url: fullUrl,
    name,
    street,
    city,
    state,
    zip,
    care_offerings: careOfferings,
    care_type: mapCareOfferingsToCrmType(careOfferings),
    administrator,
    phone,
  };
}

/**
 * Built-in HTML directory adapter for Bellhaven Senior Living.
 * Additional operators (JSON APIs, sitemaps, CMS feeds) implement the same
 * `{ id, name, parentPattern, scrape(baseUrl, fetchImpl) }` interface.
 */
export const bellhavenAdapter = {
  id: 'bellhaven',
  name: 'Bellhaven Senior Living',
  parentPattern: /bellhaven/i,

  async scrape(baseUrl, fetchImpl = fetch) {
    const cleanBase = baseUrl.replace(/\/+$/, '');

    async function fetchHtml(relPath) {
      const url = `${cleanBase}${relPath}`;
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': 'bellhaven-crm-sync/1.0' },
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
      }
      return res.text();
    }

    // Seed crawl with homepage, about page, and communities directory.
    // Newly acquired communities (e.g. Findlay) may be announced on "/"
    // before appearing in the paginated "/communities" listing.
    const pageQueue = ['/', '/about', '/communities'];
    const visitedPages = new Set();
    const communityPaths = new Set();
    const discoveredOn = new Map();

    while (pageQueue.length > 0) {
      const rel = pageQueue.shift();
      if (visitedPages.has(rel)) continue;
      visitedPages.add(rel);

      const html = await fetchHtml(rel);
      for (const href of extractLinks(html)) {
        if (href.startsWith('/communities?') && !visitedPages.has(href)) {
          pageQueue.push(href);
        } else if (/^\/communities\/[^/?#]+$/.test(href)) {
          communityPaths.add(href);
          if (!discoveredOn.has(href)) discoveredOn.set(href, []);
          if (!discoveredOn.get(href).includes(rel)) discoveredOn.get(href).push(rel);
        }
      }
    }

    const sortedPaths = [...communityPaths].sort();
    const locations = [];

    // Bounded concurrency (6 parallel requests) to be polite and fast.
    const concurrency = 6;
    for (let i = 0; i < sortedPaths.length; i += concurrency) {
      const batch = sortedPaths.slice(i, i + concurrency);
      const parsedBatch = await Promise.all(
        batch.map(async (relPath) => {
          const html = await fetchHtml(relPath);
          const loc = parseCommunityDetailHtml(html, relPath, cleanBase);
          loc.discovered_on = discoveredOn.get(relPath) || [];
          return loc;
        })
      );
      locations.push(...parsedBatch);
    }

    locations.sort((a, b) => a.name.localeCompare(b.name));
    return {
      operator_id: this.id,
      operator_name: this.name,
      scraped_at: new Date().toISOString(),
      pages_crawled: [...visitedPages],
      location_count: locations.length,
      locations,
    };
  },
};

const OPERATOR_ADAPTERS = new Map([[bellhavenAdapter.id, bellhavenAdapter]]);

export function registerOperatorAdapter(adapter) {
  if (!adapter?.id || typeof adapter.scrape !== 'function') {
    throw new Error('Operator adapter must define { id, name, parentPattern, scrape() }.');
  }
  OPERATOR_ADAPTERS.set(adapter.id, adapter);
}

export function getOperatorAdapter(operatorId = 'bellhaven') {
  const adapter = OPERATOR_ADAPTERS.get(operatorId);
  if (!adapter) {
    throw new Error(`Unknown operator adapter "${operatorId}". Available: ${[...OPERATOR_ADAPTERS.keys()].join(', ')}`);
  }
  return adapter;
}

export function listOperatorAdapters() {
  return [...OPERATOR_ADAPTERS.values()].map(({ id, name }) => ({ id, name }));
}

export async function scrapeOperator(operatorId, baseUrl, fetchImpl = fetch) {
  const adapter = getOperatorAdapter(operatorId);
  return adapter.scrape(baseUrl, fetchImpl);
}

export async function scrapeBellhavenLocations(baseUrl, fetchImpl = fetch) {
  return bellhavenAdapter.scrape(baseUrl, fetchImpl);
}

/**
 * Scrape-count circuit breaker: halts orphan detection if a site redesign or
 * partial outage causes scraped locations to drop sharply compared to the last
 * healthy baseline (or returns zero locations).
 */
export function evaluateScrapeHealth({
  currentCount,
  previousCount = null,
  minLocations = 1,
  maxDropRatio = 0.2,
  forceOrphans = false,
}) {
  if (currentCount < minLocations) {
    return {
      tripped: !forceOrphans,
      severity: 'critical',
      current_count: currentCount,
      previous_count: previousCount,
      drop_ratio: previousCount ? 1 : null,
      reason: `Scrape returned ${currentCount} locations (below minimum floor of ${minLocations}). Orphan detection halted to prevent mass false removals.`,
    };
  }

  if (previousCount && previousCount > 0) {
    const drop = previousCount - currentCount;
    const dropRatio = drop / previousCount;
    if (dropRatio > maxDropRatio) {
      return {
        tripped: !forceOrphans,
        severity: 'warning',
        current_count: currentCount,
        previous_count: previousCount,
        drop_ratio: Number(dropRatio.toFixed(4)),
        reason: `Scraped location count dropped ${(dropRatio * 100).toFixed(1)}% (${previousCount} → ${currentCount}, threshold ${(maxDropRatio * 100).toFixed(0)}%). Orphan detection halted until layout/feed health is verified.`,
      };
    }
  }

  return {
    tripped: false,
    severity: 'ok',
    current_count: currentCount,
    previous_count: previousCount,
    drop_ratio: previousCount && previousCount > 0 ? Number(((previousCount - currentCount) / previousCount).toFixed(4)) : 0,
    reason: 'Scrape volume within healthy bounds.',
  };
}
