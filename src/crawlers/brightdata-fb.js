import { sleep } from './http.js';

const BRIGHTDATA_API = 'https://api.brightdata.com/datasets/v3';
const MARKETPLACE_DATASET_ID = 'gd_lvt9iwuh6fbcwmx1a';

function extractCity(suburb) {
  const s = String(suburb || 'Melbourne').trim();
  // Bright Data Marketplace search expects a major city name (e.g., "Melbourne")
  if (/melbourne|blackburn|box hill|nunawading|mitcham|burwood|doncaster|clayton|vic/i.test(s)) {
    return 'Melbourne';
  }
  return s.replace(/\s+\d{4}.*$/, '').trim() || 'Melbourne';
}

function parsePriceValue(row) {
  const candidates = [
    row.final_price,
    row.price,
    row.listing_price?.amount,
    row.formatted_price,
    row.initial_price,
  ];
  for (const val of candidates) {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string') {
      const m = val.replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
      if (m) return Number(m[1]);
    }
  }
  return null;
}

async function bdRequest(path, token, body = null) {
  const res = await fetch(`${BRIGHTDATA_API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 240);
    throw new Error(`Bright Data HTTP ${res.status}: ${detail}`);
  }
  return await res.json();
}

/**
 * Optional Facebook Marketplace crawler powered by Bright Data Datasets v3 API.
 * Requires BRIGHTDATA_API_TOKEN in .env (new accounts get 5,000 free credits/month).
 * No Facebook login, cookies, or browser automation required.
 */
export async function crawlBrightDataFacebook(source, watchItems, settings = {}) {
  const token = process.env.BRIGHTDATA_API_TOKEN;
  if (!token) {
    return [];
  }

  const city = extractCity(settings.suburb);
  const limitPerInput = Math.max(1, Math.min(20, Number(process.env.BRIGHTDATA_LIMIT_PER_ITEM) || 8));
  const activeItems = watchItems.filter((w) => w.active);
  if (activeItems.length === 0) return [];

  // Build search inputs: keyword/sale watchers use their top search phrases; product watchers use their clean name
  const inputs = [];
  const seenQueries = new Set();
  for (const w of activeItems) {
    const queries =
      w.searchType === 'keyword'
        ? (w.keywords || [w.name]).slice(0, 3)
        : [w.name.replace(/\s*\(.*?\)\s*/g, '').trim()];

    for (const q of queries) {
      const key = q.toLowerCase();
      if (!key || seenQueries.has(key)) continue;
      seenQueries.add(key);
      inputs.push({
        keyword: q,
        city,
        date_listed: 'last_7_days',
      });
    }
  }

  if (inputs.length === 0) return [];

  const params = new URLSearchParams({
    dataset_id: MARKETPLACE_DATASET_ID,
    type: 'discover_new',
    discover_by: 'keyword',
    limit_per_input: String(limitPerInput),
    include_errors: 'true',
  });

  const triggerRes = await bdRequest(`/trigger?${params.toString()}`, token, inputs);
  const snapshotId = triggerRes?.snapshot_id;
  if (!snapshotId) {
    throw new Error('Bright Data did not return a snapshot_id');
  }

  // Poll until snapshot is ready (max ~6 minutes)
  const deadline = Date.now() + 360000;
  while (Date.now() < deadline) {
    await sleep(8000);
    let st;
    try {
      const prog = await bdRequest(`/progress/${snapshotId}`, token);
      st = prog?.status;
    } catch {
      st = 'running';
    }
    if (st === 'ready') break;
    if (st === 'failed') {
      throw new Error(`Bright Data snapshot ${snapshotId} failed`);
    }
  }

  const rawRows = await bdRequest(`/snapshot/${snapshotId}?format=json`, token);
  const rows = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];

  const results = [];
  const seenUrls = new Set();

  for (const row of rows) {
    if (!row || row.error) continue;
    const url = row.url || row.listing_url || '';
    const title = String(row.title || row.name || '').trim();
    if (!title || !url || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const price = parsePriceValue(row);
    const compareAt =
      typeof row.initial_price === 'number' && price && row.initial_price > price
        ? row.initial_price
        : null;

    const imageUrl =
      row.primary_image ||
      (Array.isArray(row.images) ? row.images[0] : '') ||
      row.image_url ||
      '';

    const location =
      row.location ||
      row.location_text ||
      row.city ||
      `${city} VIC`;

    const sellerInfo = row.seller_name ? `Seller: ${row.seller_name}. ` : '';
    const desc = `${sellerInfo}${String(row.description || row.listing_description || '').trim()}`.slice(0, 900);

    results.push({
      sourceId: source.id,
      sourceName: source.name,
      externalId: `fb-${row.product_id || row.id || Buffer.from(url).toString('base64').slice(0, 16)}`,
      title,
      description: desc || `${title} listed on Facebook Marketplace (${location}).`,
      price,
      compareAtPrice: compareAt,
      condition: row.condition || 'Used (Facebook Marketplace)',
      url,
      imageUrl,
      location,
      deliveryNote: 'Private seller on Facebook Marketplace — arrange pickup or Airtasker/van',
      vendor: row.seller_name || 'Facebook Marketplace Seller',
      sourceCategory: row.category || 'marketplace',
      tags: [row.category, row.condition, row.input?.keyword].filter(Boolean),
    });
  }

  return results;
}
