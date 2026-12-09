import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, DEFAULT_SOURCES, DEFAULT_WATCH_ITEMS } from './defaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'deal-scout.json');

function createInitialData() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    sources: DEFAULT_SOURCES.map((s) => ({ ...s })),
    watchItems: DEFAULT_WATCH_ITEMS.map((w) => ({
      ...w,
      createdAt: new Date().toISOString(),
    })),
    listings: [],
    crawlRuns: [],
    brightDataUsage: {},
  };
}

let state = null;

export function initDb(customPath = null) {
  const targetPath = customPath || DB_PATH;
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (fs.existsSync(targetPath)) {
    try {
      const raw = fs.readFileSync(targetPath, 'utf-8');
      const parsed = JSON.parse(raw);
      state = {
        version: 1,
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
        sources: Array.isArray(parsed.sources) && parsed.sources.length ? parsed.sources : DEFAULT_SOURCES.map((s) => ({ ...s })),
        watchItems: Array.isArray(parsed.watchItems) ? parsed.watchItems : DEFAULT_WATCH_ITEMS.map((w) => ({ ...w, createdAt: new Date().toISOString() })),
        listings: Array.isArray(parsed.listings) ? parsed.listings : [],
        crawlRuns: Array.isArray(parsed.crawlRuns) ? parsed.crawlRuns : [],
        brightDataUsage: parsed.brightDataUsage && typeof parsed.brightDataUsage === 'object' ? parsed.brightDataUsage : {},
      };
    } catch (err) {
      console.error('[db] Failed to parse existing DB, backing up and reinitializing:', err.message);
      fs.copyFileSync(targetPath, `${targetPath}.bak.${Date.now()}`);
      state = createInitialData();
      saveDb(targetPath);
    }
  } else {
    state = createInitialData();
    saveDb(targetPath);
  }
  return state;
}

export function getBrightDataMonthKey(date = new Date()) {
  return date.toISOString().slice(0, 7); // YYYY-MM
}

export function getBrightDataUsage(monthKey = getBrightDataMonthKey()) {
  const db = getState();
  db.brightDataUsage = db.brightDataUsage || {};
  return db.brightDataUsage[monthKey] || { records: 0, queries: 0, runs: 0, lastRunAt: null };
}

export function recordBrightDataUsage({ records = 0, queries = 0 } = {}) {
  const db = getState();
  const key = getBrightDataMonthKey();
  db.brightDataUsage = db.brightDataUsage || {};
  const cur = db.brightDataUsage[key] || { records: 0, queries: 0, runs: 0, lastRunAt: null };
  cur.records += records;
  cur.queries += queries;
  cur.runs += 1;
  cur.lastRunAt = new Date().toISOString();
  db.brightDataUsage[key] = cur;
  saveDb();
  return cur;
}

export function saveDb(customPath = null) {
  const targetPath = customPath || DB_PATH;
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmpPath, targetPath);
}

export function getState() {
  if (!state) initDb();
  return state;
}

export function getSettings() {
  return getState().settings;
}

export function updateSettings(patch) {
  const db = getState();
  const allowed = [
    'suburb',
    'timezone',
    'cronExpression',
    'scheduleEnabled',
    'aiProvider',
    'geminiModel',
    'openaiModel',
    'ollamaUrl',
    'ollamaModel',
  ];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      db.settings[key] = patch[key];
    }
  }
  saveDb();
  return db.settings;
}

export function listWatchItems() {
  return getState().watchItems;
}

export function getWatchItem(id) {
  return getState().watchItems.find((w) => w.id === id) || null;
}

export function addWatchItem(item) {
  const db = getState();
  const now = new Date().toISOString();
  const record = {
    id: item.id || `watch-${crypto.randomBytes(4).toString('hex')}`,
    name: String(item.name || '').trim(),
    searchType: item.searchType === 'keyword' ? 'keyword' : 'product',
    quantity: Number(item.quantity) || 1,
    optional: Boolean(item.optional),
    active: item.active !== false,
    category: item.category || (item.searchType === 'keyword' ? 'sale' : 'general'),
    keywords: Array.isArray(item.keywords) && item.keywords.length ? item.keywords : [String(item.name || '').trim().toLowerCase()],
    excludeKeywords: Array.isArray(item.excludeKeywords) ? item.excludeKeywords : [],
    minPrice: item.minPrice != null && item.minPrice !== '' ? Number(item.minPrice) : 0,
    maxPrice: item.maxPrice != null && item.maxPrice !== '' ? Number(item.maxPrice) : null,
    notes: String(item.notes || '').trim(),
    ik2Categories: Array.isArray(item.ik2Categories) ? item.ik2Categories : [],
    createdAt: now,
  };
  db.watchItems.unshift(record);
  saveDb();
  return record;
}

export function updateWatchItem(id, patch) {
  const db = getState();
  const item = db.watchItems.find((w) => w.id === id);
  if (!item) return null;
  const fields = [
    'name', 'searchType', 'quantity', 'optional', 'active', 'category',
    'keywords', 'excludeKeywords', 'minPrice', 'maxPrice', 'notes', 'ik2Categories',
  ];
  for (const field of fields) {
    if (patch[field] !== undefined) {
      item[field] = patch[field];
    }
  }
  item.updatedAt = new Date().toISOString();
  saveDb();
  return item;
}

export function deleteWatchItem(id, { removeUnmarkedListings = true } = {}) {
  const db = getState();
  const idx = db.watchItems.findIndex((w) => w.id === id);
  if (idx === -1) return false;
  db.watchItems.splice(idx, 1);
  if (removeUnmarkedListings) {
    db.listings = db.listings.filter((l) => l.watchItemId !== id || l.status === 'interested');
  }
  saveDb();
  return true;
}

export function listSources() {
  return getState().sources;
}

export function addSource(src) {
  const db = getState();
  const record = {
    id: src.id || `src-${crypto.randomBytes(4).toString('hex')}`,
    name: String(src.name || '').trim(),
    type: src.type || 'shopify', // 'shopify' | 'rss' | 'ik2' | 'ozbargain'
    url: String(src.url || '').trim().replace(/\/+$/, ''),
    location: String(src.location || 'Custom Source').trim(),
    deliveryNote: String(src.deliveryNote || '').trim(),
    enabled: src.enabled !== false,
    builtIn: false,
    createdAt: new Date().toISOString(),
  };
  db.sources.push(record);
  saveDb();
  return record;
}

export function updateSource(id, patch) {
  const db = getState();
  const src = db.sources.find((s) => s.id === id);
  if (!src) return null;
  for (const field of ['name', 'url', 'location', 'deliveryNote', 'enabled']) {
    if (patch[field] !== undefined) src[field] = patch[field];
  }
  saveDb();
  return src;
}

export function deleteSource(id) {
  const db = getState();
  const idx = db.sources.findIndex((s) => s.id === id);
  if (idx === -1) return false;
  db.sources.splice(idx, 1);
  saveDb();
  return true;
}

export function listListings() {
  return getState().listings;
}

export function getListing(id) {
  return getState().listings.find((l) => l.id === id) || null;
}

export function upsertListing(candidate) {
  const db = getState();
  const now = new Date().toISOString();
  const existing = db.listings.find(
    (l) =>
      l.watchItemId === candidate.watchItemId &&
      ((candidate.externalId && l.sourceId === candidate.sourceId && l.externalId === candidate.externalId) ||
        (candidate.url && l.url === candidate.url))
  );

  if (existing) {
    let priceDropped = false;
    let previousPrice = existing.price;
    if (
      typeof candidate.price === 'number' &&
      typeof existing.price === 'number' &&
      candidate.price > 0 &&
      candidate.price !== existing.price
    ) {
      existing.priceHistory = existing.priceHistory || [];
      existing.priceHistory.push({ price: existing.price, date: existing.lastSeenAt || existing.firstSeenAt });
      if (candidate.price < existing.price) {
        priceDropped = true;
      }
      existing.price = candidate.price;
    }

    existing.title = candidate.title || existing.title;
    existing.description = candidate.description || existing.description;
    existing.compareAtPrice = candidate.compareAtPrice ?? existing.compareAtPrice;
    existing.condition = candidate.condition || existing.condition;
    existing.imageUrl = candidate.imageUrl || existing.imageUrl;
    existing.location = candidate.location || existing.location;
    existing.deliveryNote = candidate.deliveryNote || existing.deliveryNote;
    existing.vendor = candidate.vendor || existing.vendor;
    existing.tags = candidate.tags || existing.tags;
    existing.lastSeenAt = now;
    existing.isAvailable = true;

    if (candidate.ai) {
      existing.ai = candidate.ai;
    }

    return { listing: existing, isNew: false, priceDropped, previousPrice };
  }

  const record = {
    id: `lst-${crypto.randomBytes(5).toString('hex')}`,
    watchItemId: candidate.watchItemId,
    sourceId: candidate.sourceId,
    sourceName: candidate.sourceName,
    externalId: candidate.externalId || null,
    title: candidate.title,
    description: candidate.description || '',
    price: typeof candidate.price === 'number' ? candidate.price : null,
    compareAtPrice: typeof candidate.compareAtPrice === 'number' ? candidate.compareAtPrice : null,
    currency: 'AUD',
    condition: candidate.condition || 'Used / Clearance',
    url: candidate.url,
    imageUrl: candidate.imageUrl || '',
    location: candidate.location || '',
    deliveryNote: candidate.deliveryNote || '',
    vendor: candidate.vendor || '',
    tags: candidate.tags || [],
    status: 'new', // 'new' | 'interested' | 'hidden'
    userNote: '',
    ai: candidate.ai || null,
    priceHistory: [],
    isAvailable: true,
    firstSeenAt: now,
    lastSeenAt: now,
  };
  db.listings.unshift(record);
  return { listing: record, isNew: true, priceDropped: false, previousPrice: null };
}

export function updateListing(id, patch) {
  const db = getState();
  const listing = db.listings.find((l) => l.id === id);
  if (!listing) return null;
  if (patch.status && ['new', 'interested', 'hidden'].includes(patch.status)) {
    listing.status = patch.status;
  }
  if (patch.userNote !== undefined) {
    listing.userNote = String(patch.userNote);
  }
  if (patch.ai !== undefined) {
    listing.ai = patch.ai;
  }
  listing.updatedAt = new Date().toISOString();
  saveDb();
  return listing;
}

export function deleteListing(id) {
  const db = getState();
  const idx = db.listings.findIndex((l) => l.id === id);
  if (idx === -1) return false;
  db.listings.splice(idx, 1);
  saveDb();
  return true;
}

export function recordCrawlRun(run) {
  const db = getState();
  db.crawlRuns.unshift(run);
  if (db.crawlRuns.length > 30) {
    db.crawlRuns = db.crawlRuns.slice(0, 30);
  }
  saveDb();
  return run;
}

export function listCrawlRuns() {
  return getState().crawlRuns;
}
