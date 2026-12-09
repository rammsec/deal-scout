import {
  getSettings,
  listSources,
  listWatchItems,
  recordCrawlRun,
  saveDb,
  upsertListing,
} from '../db.js';
import { matchListingToWatchItem } from '../matching.js';
import { scoreListing } from '../scorer.js';
import { crawlIk2 } from './ik2.js';
import { crawlShopify } from './shopify.js';
import { crawlGenericRss, crawlOzBargain } from './ozbargain.js';
import { crawlBrightDataFacebook } from './brightdata-fb.js';

let currentRun = {
  running: false,
  startedAt: null,
  currentSource: null,
  sourcesCompleted: 0,
  sourcesTotal: 0,
  matchedCount: 0,
  newCount: 0,
};

export function getCrawlStatus() {
  return { ...currentRun };
}

async function fetchSourceItems(source, watchItems, settings, trigger) {
  if (source.type === 'ik2') return await crawlIk2(source, watchItems);
  if (source.type === 'shopify') return await crawlShopify(source);
  if (source.type === 'ozbargain') return await crawlOzBargain(source);
  if (source.type === 'rss') return await crawlGenericRss(source);
  if (source.type === 'brightdata_fb') return await crawlBrightDataFacebook(source, watchItems, settings, { trigger });
  throw new Error(`Unsupported source type: ${source.type}`);
}

/**
 * Runs a full or single-watch-item crawl across all enabled sources.
 */
export async function runCrawl({ watchItemId = null, trigger = 'manual' } = {}) {
  if (currentRun.running) {
    return { alreadyRunning: true, status: getCrawlStatus() };
  }

  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const settings = getSettings();
  const allWatch = listWatchItems();
  const activeWatchItems = watchItemId
    ? allWatch.filter((w) => w.id === watchItemId)
    : allWatch.filter((w) => w.active);

  const enabledSources = listSources().filter((s) => s.enabled);

  currentRun = {
    running: true,
    startedAt,
    currentSource: 'Starting...',
    sourcesCompleted: 0,
    sourcesTotal: enabledSources.length,
    matchedCount: 0,
    newCount: 0,
  };

  const sourceSummaries = [];
  let totalScanned = 0;
  let totalMatched = 0;
  let totalNew = 0;
  let totalPriceDrops = 0;

  try {
    if (activeWatchItems.length === 0) {
      return {
        skipped: true,
        reason: 'No active watched items to crawl.',
      };
    }

    for (const source of enabledSources) {
      currentRun.currentSource = source.name;
      const srcStart = Date.now();
      let rawItems = [];
      let error = null;

      try {
        rawItems = await fetchSourceItems(source, activeWatchItems, settings, trigger);
      } catch (err) {
        error = err.message;
        console.warn(`[crawl] Source ${source.name} failed:`, err.message);
      }

      let srcMatched = 0;
      let srcNew = 0;
      totalScanned += rawItems.length;

      for (const raw of rawItems) {
        for (const watchItem of activeWatchItems) {
          const match = matchListingToWatchItem(raw, watchItem);
          if (!match.matched) continue;

          const upsertRes = upsertListing({
            ...raw,
            watchItemId: watchItem.id,
          });

          // Score if brand new, missing AI score, or price dropped
          if (upsertRes.isNew || !upsertRes.listing.ai || upsertRes.priceDropped) {
            upsertRes.listing.ai = await scoreListing(upsertRes.listing, watchItem, settings, {
              priceDropped: upsertRes.priceDropped,
              previousPrice: upsertRes.previousPrice,
            });
          }

          srcMatched++;
          totalMatched++;
          if (upsertRes.isNew) {
            srcNew++;
            totalNew++;
          }
          if (upsertRes.priceDropped) {
            totalPriceDrops++;
          }
          currentRun.matchedCount = totalMatched;
          currentRun.newCount = totalNew;
        }
      }

      sourceSummaries.push({
        sourceId: source.id,
        sourceName: source.name,
        scanned: rawItems.length,
        matched: srcMatched,
        newItems: srcNew,
        durationMs: Date.now() - srcStart,
        error,
      });

      currentRun.sourcesCompleted++;
      saveDb();
    }

    const runSummary = {
      id: `run-${Date.now()}`,
      trigger,
      watchItemId,
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      totalScanned,
      totalMatched,
      totalNew,
      totalPriceDrops,
      sources: sourceSummaries,
    };

    recordCrawlRun(runSummary);
    return runSummary;
  } finally {
    currentRun = {
      running: false,
      startedAt: null,
      currentSource: null,
      sourcesCompleted: enabledSources.length,
      sourcesTotal: enabledSources.length,
      matchedCount: totalMatched,
      newCount: totalNew,
    };
  }
}
