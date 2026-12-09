import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSettings, initDb, listCrawlRuns, listListings, listSources, listWatchItems } from './db.js';
import { buildExternalSearchLinks } from './matching.js';
import { getAiProviderStatus } from './scorer.js';
import { describeCron } from './scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');

initDb();

const settings = getSettings();
const snapshot = {
  settings,
  aiStatus: getAiProviderStatus(settings),
  scheduler: {
    active: true,
    cronExpression: settings.cronExpression,
    timezone: settings.timezone,
    description: describeCron(settings.cronExpression, settings.timezone),
  },
  crawlStatus: { running: false },
  sources: listSources(),
  watchItems: listWatchItems().map((w) => ({
    ...w,
    externalLinks: buildExternalSearchLinks(w, settings.suburb),
  })),
  listings: listListings(),
  crawlRuns: listCrawlRuns().slice(0, 10),
  builtAt: new Date().toISOString(),
};

fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST_DIR, 'data'), { recursive: true });

// Copy static frontend files and fix root-relative paths for GitHub Pages subpath hosting
for (const file of fs.readdirSync(PUBLIC_DIR)) {
  const srcPath = path.join(PUBLIC_DIR, file);
  const dstPath = path.join(DIST_DIR, file);
  if (file === 'index.html') {
    let html = fs.readFileSync(srcPath, 'utf-8');
    html = html.replace('href="/styles.css"', 'href="./styles.css"');
    html = html.replace('src="/app.js"', 'src="./app.js"');
    fs.writeFileSync(dstPath, html, 'utf-8');
  } else {
    fs.copyFileSync(srcPath, dstPath);
  }
}

fs.writeFileSync(path.join(DIST_DIR, 'data', 'state.json'), JSON.stringify(snapshot), 'utf-8');
console.log(`[build-static] Built dist/ with ${snapshot.listings.length} listings across ${snapshot.watchItems.length} watched items.`);
