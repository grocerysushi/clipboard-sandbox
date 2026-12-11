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

export async function scrapeBellhavenLocations(baseUrl, fetchImpl = fetch) {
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
  // Crucially, some newly acquired communities (e.g. Findlay) are announced on "/"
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
    scraped_at: new Date().toISOString(),
    pages_crawled: [...visitedPages],
    location_count: locations.length,
    locations,
  };
}
