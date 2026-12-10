import { getBrightDataUsage, recordBrightDataUsage } from '../db.js';
import { sleep } from './http.js';

const BRIGHTDATA_API = 'https://api.brightdata.com/datasets/v3';
const MARKETPLACE_DATASET_ID = 'gd_lvt9iwuh6fbcwmx1a';

// Conservative defaults to stay well inside Bright Data's 5,000 free credits/month
export function getBrightDataBudgetConfig() {
  const rawCooldown = process.env.BRIGHTDATA_MIN_HOURS_BETWEEN_RUNS;
  const minHoursBetweenRuns =
    rawCooldown !== undefined && rawCooldown !== '' && Number.isFinite(Number(rawCooldown))
      ? Math.max(0, Number(rawCooldown))
      : 20;
  return {
    monthlyBudget: Math.max(50, Number(process.env.BRIGHTDATA_MONTHLY_BUDGET) || 2500),
    limitPerInput: Math.max(1, Math.min(15, Number(process.env.BRIGHTDATA_LIMIT_PER_ITEM) || 8)),
    maxQueriesPerRun: Math.max(1, Math.min(15, Number(process.env.BRIGHTDATA_MAX_QUERIES_PER_RUN) || 6)),
    minHoursBetweenRuns,
    configured: Boolean(process.env.BRIGHTDATA_API_TOKEN),
  };
}

function extractCity(suburb) {
  const s = String(suburb || 'Melbourne, Australia').trim();
  if (/melbourne|blackburn|box hill|nunawading|mitcham|burwood|doncaster|clayton|vic/i.test(s)) {
    return 'Melbourne, Australia';
  }
  const cleaned = s.replace(/\s+\d{4}.*$/, '').trim();
  return cleaned.includes(',') ? cleaned : `${cleaned || 'Melbourne'}, Australia`;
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
 * Checks whether a Bright Data run is allowed under monthly budget & cooldown guardrails.
 */
export function checkBrightDataGuardrails(usage, config, { nowMs = Date.now(), force = false } = {}) {
  if (!config.configured) {
    return { allowed: false, reason: 'BRIGHTDATA_API_TOKEN not set' };
  }
  const remaining = config.monthlyBudget - (usage.records || 0);
  if (remaining <= 0) {
    return {
      allowed: false,
      reason: `Monthly safety cap reached (${usage.records}/${config.monthlyBudget} records). Resets next month.`,
    };
  }
  if (!force && usage.lastRunAt && config.minHoursBetweenRuns > 0) {
    const elapsedHrs = (nowMs - new Date(usage.lastRunAt).getTime()) / 3600000;
    if (elapsedHrs < config.minHoursBetweenRuns) {
      const waitHrs = (config.minHoursBetweenRuns - elapsedHrs).toFixed(1);
      return {
        allowed: false,
        reason: `Cooldown active (last FB Marketplace API run was ${elapsedHrs.toFixed(1)}h ago; next allowed in ${waitHrs}h to protect 5,000/mo quota).`,
      };
    }
  }
  return { allowed: true, remaining };
}

/**
 * Selects up to maxQueriesPerRun queries from keyword/sale watch items only
 * (product items are already covered by free local AU crawlers).
 */
export function buildPrioritizedQueries(watchItems, city, { maxQueries = 8, keywordsOnly = true } = {}) {
  const active = watchItems.filter((w) => {
    if (!w.active || w.fbEnabled === false) return false;
    if (keywordsOnly && w.searchType !== 'keyword') return false;
    return true;
  });

  const sorted = [...active].sort((a, b) => {
    const rank = (w) => (w.searchType === 'keyword' ? 0 : w.optional ? 2 : 1);
    return rank(a) - rank(b);
  });

  const inputs = [];
  const seen = new Set();

  for (const w of sorted) {
    if (inputs.length >= maxQueries) break;
    const queries =
      w.searchType === 'keyword'
        ? (w.keywords || [w.name])
        : [w.name.replace(/\s*\(.*?\)\s*/g, '').trim()];

    for (const q of queries) {
      if (inputs.length >= maxQueries) break;
      const key = q.toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      inputs.push({ keyword: q, city });
    }
  }
  return inputs;
}

/**
 * Optional Facebook Marketplace crawler powered by Bright Data Datasets v3 API.
 * Enforces strict monthly budget, 20h cooldown, and per-run query caps so you
 * stay safely within Bright Data's 5,000 free credits/month.
 */
export async function crawlBrightDataFacebook(source, watchItems, settings = {}, { trigger = 'manual' } = {}) {
  const config = getBrightDataBudgetConfig();
  if (!config.configured) return [];

  // Only run automatically on nightly/cli/manual full crawls — never burn credits on quick single-item adds
  if (trigger === 'item-added') {
    console.log('[brightdata-fb] Skipping on item-added quick crawl to preserve monthly quota (will include in nightly run).');
    return [];
  }

  const usage = getBrightDataUsage();
  const guard = checkBrightDataGuardrails(usage, config);
  if (!guard.allowed) {
    console.log(`[brightdata-fb] Skipped: ${guard.reason}`);
    return [];
  }

  const city = extractCity(settings.suburb);
  // Dynamically shrink queries if remaining monthly budget is getting tight
  const maxByBudget = Math.max(1, Math.floor(guard.remaining / config.limitPerInput));
  const maxQueries = Math.min(config.maxQueriesPerRun, maxByBudget);
  const keywordsOnly = process.env.BRIGHTDATA_KEYWORDS_ONLY !== 'false';
  const inputs = buildPrioritizedQueries(watchItems, city, {
    maxQueries,
    keywordsOnly,
  });

  if (inputs.length === 0) return [];

  const token = process.env.BRIGHTDATA_API_TOKEN;
  const params = new URLSearchParams({
    dataset_id: MARKETPLACE_DATASET_ID,
    type: 'discover_new',
    discover_by: 'keyword',
    limit_per_input: String(config.limitPerInput),
    include_errors: 'true',
  });

  const triggerRes = await bdRequest(`/trigger?${params.toString()}`, token, inputs);
  const snapshotId = triggerRes?.snapshot_id;
  if (!snapshotId) {
    throw new Error('Bright Data did not return a snapshot_id');
  }
  console.log(`[brightdata-fb] Triggered snapshot ${snapshotId} for ${inputs.length} query(ies): ${inputs.map((i) => `"${i.keyword}"`).join(', ')}`);

  // Poll until snapshot is ready (max 15 minutes — Bright Data Marketplace jobs with 6 queries can take 8-12 min)
  const deadline = Date.now() + 900000;
  let lastStatus = 'running';
  while (Date.now() < deadline) {
    await sleep(10000);
    try {
      const prog = await bdRequest(`/progress/${snapshotId}`, token);
      lastStatus = prog?.status || 'running';
    } catch {
      lastStatus = 'running';
    }
    if (lastStatus === 'ready') break;
    if (lastStatus === 'failed') {
      throw new Error(`Bright Data snapshot ${snapshotId} failed`);
    }
  }

  if (lastStatus !== 'ready') {
    throw new Error(`Bright Data snapshot ${snapshotId} timed out (still "${lastStatus}" after 15m)`);
  }

  const rawRows = await bdRequest(`/snapshot/${snapshotId}?format=json`, token);
  const rows = Array.isArray(rawRows) ? rawRows : rawRows ? [rawRows] : [];
  if (rows.length > 0) {
    console.log(`[brightdata-fb] Snapshot ${snapshotId} returned ${rows.length} raw row(s); sample keys: ${Object.keys(rows[0]).slice(0, 15).join(', ')}`);
  }

  const results = [];
  const seenUrls = new Set();
  const expectAu = /vic|nsw|qld|sa|wa|tas|act|nt|australia|melbourne|blackburn/i.test(String(settings.suburb || 'Melbourne'));

  for (const row of rows) {
    if (!row || row.error) continue;
    if (expectAu && row.country_code && String(row.country_code).toUpperCase() !== 'AU') {
      continue;
    }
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

  if (results.length > 0) {
    recordBrightDataUsage({ records: results.length, queries: inputs.length });
  }
  console.log(
    `[brightdata-fb] Fetched ${results.length} listings using ${inputs.length} queries (monthly total: ${usage.records + results.length}/${config.monthlyBudget}).`
  );

  return results;
}
