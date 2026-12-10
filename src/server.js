import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  addSource,
  addWatchItem,
  deleteListing,
  deleteSource,
  deleteWatchItem,
  getListing,
  getSettings,
  getWatchItem,
  initDb,
  listCrawlRuns,
  listListings,
  listSources,
  listWatchItems,
  saveDb,
  updateListing,
  updateSettings,
  updateSource,
  updateWatchItem,
  upsertListing,
} from './db.js';
import { buildExternalSearchLinks, inferWatchDefaults } from './matching.js';
import { getAiProviderStatus, scoreListing } from './scorer.js';
import { getCrawlStatus, runCrawl } from './crawlers/index.js';
import { getSchedulerInfo, startOrReloadScheduler } from './scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

initDb();
startOrReloadScheduler({ runStartupCheck: true });

const app = express();
app.use(express.json({ limit: '2mb' }));

// Allow the local 1-click browser bookmarklet (when browsing FB Marketplace in your own browser)
// to post visible listings to your local DealScout server.
app.use('/api/listings/import-batch', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.static(PUBLIC_DIR));

function parseListField(val) {
  if (Array.isArray(val)) return val.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  if (typeof val === 'string') {
    return val
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

// Full application state snapshot
app.get('/api/state', (_req, res) => {
  const settings = getSettings();
  const watchItems = listWatchItems().map((w) => ({
    ...w,
    externalLinks: buildExternalSearchLinks(w, settings.suburb),
  }));

  res.json({
    settings,
    aiStatus: getAiProviderStatus(settings),
    scheduler: getSchedulerInfo(),
    crawlStatus: getCrawlStatus(),
    sources: listSources(),
    watchItems,
    listings: listListings(),
    crawlRuns: listCrawlRuns().slice(0, 10),
  });
});

// Watchlist CRUD
app.post('/api/watch-items', (req, res) => {
  const { name, searchType, quantity, optional, maxPrice, minPrice, keywords, excludeKeywords, notes, category, crawlNow = true } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Item name is required.' });
  }

  const inferred = inferWatchDefaults(name, parseListField(keywords), parseListField(excludeKeywords));
  const created = addWatchItem({
    name: String(name).trim(),
    searchType: searchType === 'keyword' ? 'keyword' : 'product',
    quantity: Number(quantity) || 1,
    optional: Boolean(optional),
    active: true,
    category: category || (searchType === 'keyword' ? 'sale' : 'general'),
    keywords: inferred.keywords,
    excludeKeywords: inferred.excludeKeywords,
    ik2Categories: inferred.ik2Categories,
    minPrice: minPrice !== undefined && minPrice !== '' ? Number(minPrice) : 0,
    maxPrice: maxPrice !== undefined && maxPrice !== '' ? Number(maxPrice) : null,
    notes: notes || '',
  });

  if (crawlNow && !getCrawlStatus().running) {
    // Trigger background crawl immediately for the new item
    runCrawl({ watchItemId: created.id, trigger: 'item-added' }).catch((err) => {
      console.error('[api] Background crawl after item add failed:', err.message);
    });
  }

  res.status(201).json({
    item: { ...created, externalLinks: buildExternalSearchLinks(created, getSettings().suburb) },
    crawlTriggered: Boolean(crawlNow),
  });
});

app.patch('/api/watch-items/:id', (req, res) => {
  const existing = getWatchItem(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Watch item not found.' });

  const patch = {};
  const b = req.body || {};
  if (b.name !== undefined) patch.name = String(b.name).trim();
  if (b.searchType !== undefined) patch.searchType = b.searchType === 'keyword' ? 'keyword' : 'product';
  if (b.quantity !== undefined) patch.quantity = Number(b.quantity) || 1;
  if (b.optional !== undefined) patch.optional = Boolean(b.optional);
  if (b.active !== undefined) patch.active = Boolean(b.active);
  if (b.minPrice !== undefined) patch.minPrice = b.minPrice === '' || b.minPrice === null ? 0 : Number(b.minPrice);
  if (b.maxPrice !== undefined) patch.maxPrice = b.maxPrice === '' || b.maxPrice === null ? null : Number(b.maxPrice);
  if (b.notes !== undefined) patch.notes = String(b.notes).trim();
  if (b.keywords !== undefined) patch.keywords = parseListField(b.keywords);
  if (b.excludeKeywords !== undefined) patch.excludeKeywords = parseListField(b.excludeKeywords);

  const updated = updateWatchItem(req.params.id, patch);
  res.json({ item: { ...updated, externalLinks: buildExternalSearchLinks(updated, getSettings().suburb) } });
});

app.delete('/api/watch-items/:id', (req, res) => {
  const removeListings = req.query.keepListings !== 'true';
  const ok = deleteWatchItem(req.params.id, { removeUnmarkedListings: removeListings });
  if (!ok) return res.status(404).json({ error: 'Watch item not found.' });
  res.json({ deleted: true });
});

// Listings actions (mark interested, hide, unhide, notes, delete)
app.patch('/api/listings/:id', (req, res) => {
  const updated = updateListing(req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Listing not found.' });
  res.json({ listing: updated });
});

app.delete('/api/listings/:id', (req, res) => {
  const ok = deleteListing(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Listing not found.' });
  res.json({ deleted: true });
});

// Re-score a single listing with current AI provider
app.post('/api/listings/:id/rescore', async (req, res) => {
  const listing = getListing(req.params.id);
  if (!listing) return res.status(404).json({ error: 'Listing not found.' });
  const watchItem = getWatchItem(listing.watchItemId) || { name: listing.title, maxPrice: null, notes: '' };
  const ai = await scoreListing(listing, watchItem, getSettings());
  const updated = updateListing(listing.id, { ai });
  res.json({ listing: updated });
});

// Import an external listing (e.g., Facebook Marketplace / Gumtree) and AI-rate it
app.post('/api/listings/import', async (req, res) => {
  const { watchItemId, title, price, url, sourceName, location, condition, description } = req.body || {};
  if (!watchItemId || !title || !url) {
    return res.status(400).json({ error: 'watchItemId, title, and url are required.' });
  }
  const watchItem = getWatchItem(watchItemId);
  if (!watchItem) return res.status(404).json({ error: 'Selected watch item not found.' });

  let safeUrl = String(url).trim();
  if (!/^https?:\/\//i.test(safeUrl)) {
    safeUrl = `https://${safeUrl}`;
  }

  const candidate = {
    watchItemId,
    sourceId: 'manual-import',
    sourceName: String(sourceName || 'Manual Import (FB / Gumtree)').trim(),
    externalId: `manual-${Date.now()}`,
    title: String(title).trim(),
    description: String(description || '').trim(),
    price: price !== '' && price !== null && price !== undefined ? Number(price) : null,
    condition: String(condition || 'Used (Private Seller)').trim(),
    url: safeUrl,
    location: String(location || getSettings().suburb).trim(),
    deliveryNote: 'Private pickup / arrange transport',
  };

  candidate.ai = await scoreListing(candidate, watchItem, getSettings());
  const { listing } = upsertListing(candidate);
  saveDb();

  res.status(201).json({ listing });
});

// Batch import from the 1-click browser bookmarklet (deduplicates & AI-scores only new postings)
app.post('/api/listings/import-batch', async (req, res) => {
  const { items = [], sourceName = 'Facebook Marketplace (Browser Capture)' } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Provide a non-empty items array.' });
  }

  const settings = getSettings();
  const watchItems = listWatchItems().filter((w) => w.active);
  const fallbackWatch =
    watchItems.find((w) => w.id === 'watch-move-out-sale' || w.searchType === 'keyword') || watchItems[0];

  let added = 0;
  let updated = 0;

  for (const raw of items.slice(0, 60)) {
    const title = String(raw.title || '').trim();
    const url = String(raw.url || '').trim();
    if (!title || !url) continue;

    const priceNum =
      typeof raw.price === 'number'
        ? raw.price
        : (() => {
            const m = String(raw.price || '').replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
            return m ? Number(m[1]) : null;
          })();

    const candidate = {
      watchItemId: raw.watchItemId || fallbackWatch?.id || 'watch-move-out-sale',
      sourceId: 'fb-marketplace-brightdata',
      sourceName,
      externalId: raw.externalId || `fb-cap-${url.replace(/[^a-z0-9]/gi, '').slice(-20)}`,
      title,
      description: String(raw.description || title).trim().slice(0, 900),
      price: priceNum,
      condition: 'Used (Facebook Marketplace)',
      url,
      imageUrl: String(raw.imageUrl || '').trim(),
      location: String(raw.location || settings.suburb).trim(),
      deliveryNote: 'Private seller on Facebook Marketplace — arrange pickup',
      vendor: 'Facebook Marketplace Seller',
    };

    const upsertRes = upsertListing(candidate);
    if (upsertRes.isNew || !upsertRes.listing.ai || upsertRes.priceDropped) {
      const watchItem = getWatchItem(candidate.watchItemId) || fallbackWatch || { name: title, maxPrice: null, notes: '' };
      upsertRes.listing.ai = await scoreListing(upsertRes.listing, watchItem, settings, {
        priceDropped: upsertRes.priceDropped,
        previousPrice: upsertRes.previousPrice,
      });
    }
    if (upsertRes.isNew) added++;
    else updated++;
  }

  saveDb();
  res.status(201).json({ added, updated, totalProcessed: added + updated });
});

// Crawl trigger & live status
app.get('/api/crawl/status', (_req, res) => {
  res.json({
    crawlStatus: getCrawlStatus(),
    scheduler: getSchedulerInfo(),
    lastRun: listCrawlRuns()[0] || null,
  });
});

app.post('/api/crawl', async (req, res) => {
  const { watchItemId = null, async: runAsync = true } = req.body || {};
  if (getCrawlStatus().running) {
    return res.status(409).json({ error: 'A crawl is already running.', crawlStatus: getCrawlStatus() });
  }

  if (runAsync) {
    runCrawl({ watchItemId, trigger: 'manual' }).catch((err) => {
      console.error('[api] Crawl error:', err.message);
    });
    return res.status(202).json({ started: true, crawlStatus: getCrawlStatus() });
  }

  const summary = await runCrawl({ watchItemId, trigger: 'manual' });
  res.json({ summary });
});

// Sources management (toggle or add custom Shopify / RSS source)
app.post('/api/sources', (req, res) => {
  const { name, type, url, location, deliveryNote } = req.body || {};
  if (!name || !url || !['shopify', 'rss'].includes(type)) {
    return res.status(400).json({ error: 'Provide name, url, and type ("shopify" or "rss").' });
  }
  const created = addSource({ name, type, url, location, deliveryNote, enabled: true });
  res.status(201).json({ source: created });
});

app.patch('/api/sources/:id', (req, res) => {
  const updated = updateSource(req.params.id, req.body || {});
  if (!updated) return res.status(404).json({ error: 'Source not found.' });
  res.json({ source: updated });
});

app.delete('/api/sources/:id', (req, res) => {
  const ok = deleteSource(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Source not found.' });
  res.json({ deleted: true });
});

// Settings & nightly schedule
app.patch('/api/settings', (req, res) => {
  const updated = updateSettings(req.body || {});
  const scheduler = startOrReloadScheduler();
  res.json({
    settings: updated,
    scheduler,
    aiStatus: getAiProviderStatus(updated),
  });
});

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`\nDealScout running at http://${HOST}:${PORT}`);
  console.log(`Nightly schedule: ${getSchedulerInfo().description}\n`);
});
