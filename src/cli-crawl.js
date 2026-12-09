import 'dotenv/config';
import { initDb } from './db.js';
import { runCrawl } from './crawlers/index.js';

initDb();
console.log('[cli-crawl] Running DealScout crawl...');
const res = await runCrawl({ trigger: 'cli' });
console.log(JSON.stringify(res, null, 2));
