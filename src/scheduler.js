import cron from 'node-cron';
import { getSettings, listCrawlRuns } from './db.js';
import { getCrawlStatus, runCrawl } from './crawlers/index.js';

let scheduledTask = null;
let wakeWatchdog = null;

const CATCHUP_THRESHOLD_HOURS = 20;

export function describeCron(expr, timezone) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length === 5 && parts[2] === '*' && parts[3] === '*' && parts[4] === '*') {
    const min = parts[0].padStart(2, '0');
    const hourNum = Number(parts[1]);
    if (Number.isInteger(hourNum) && hourNum >= 0 && hourNum <= 23) {
      const ampm = hourNum >= 12 ? 'PM' : 'AM';
      const hr12 = hourNum % 12 === 0 ? 12 : hourNum % 12;
      return `Daily at ${hr12}:${min} ${ampm} (${timezone})`;
    }
  }
  return `Cron "${expr}" (${timezone})`;
}

/**
 * Checks whether a scheduled nightly crawl was missed (e.g., laptop was off or asleep).
 * If >= 20 hours have passed since the last successful crawl, runs an automatic catch-up crawl.
 */
export async function checkAndRunCatchup(reason = 'startup-catchup') {
  const settings = getSettings();
  if (!settings.scheduleEnabled) return { ran: false, reason: 'Schedule paused' };
  if (getCrawlStatus().running) return { ran: false, reason: 'Crawl already running' };

  const lastRun = listCrawlRuns()[0];
  if (!lastRun?.finishedAt) {
    console.log(`[scheduler] No prior crawl found — running initial catch-up crawl (${reason})...`);
    const res = await runCrawl({ trigger: reason });
    return { ran: true, res };
  }

  const elapsedHours = (Date.now() - new Date(lastRun.finishedAt).getTime()) / 3600000;
  if (elapsedHours >= CATCHUP_THRESHOLD_HOURS) {
    console.log(
      `[scheduler] Last crawl was ${elapsedHours.toFixed(1)}h ago (missed scheduled window while laptop was off/asleep). Running catch-up crawl...`
    );
    const res = await runCrawl({ trigger: reason });
    return { ran: true, res };
  }

  return {
    ran: false,
    reason: `Up to date (last crawl ${elapsedHours.toFixed(1)}h ago)`,
  };
}

export function startOrReloadScheduler({ runStartupCheck = false } = {}) {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
  if (wakeWatchdog) {
    clearInterval(wakeWatchdog);
    wakeWatchdog = null;
  }

  const settings = getSettings();
  if (!settings.scheduleEnabled) {
    console.log('[scheduler] Nightly schedule is paused.');
    return { active: false, description: 'Schedule paused' };
  }

  const expr = settings.cronExpression || '0 2 * * *';
  const tz = settings.timezone || 'Australia/Melbourne';

  if (!cron.validate(expr)) {
    console.warn(`[scheduler] Invalid cron expression "${expr}", falling back to "0 2 * * *"`);
  }
  const safeExpr = cron.validate(expr) ? expr : '0 2 * * *';

  scheduledTask = cron.schedule(
    safeExpr,
    async () => {
      console.log(`[scheduler] Starting scheduled nightly crawl (${new Date().toISOString()})...`);
      try {
        const res = await runCrawl({ trigger: 'nightly' });
        console.log(
          `[scheduler] Nightly crawl complete: scanned ${res.totalScanned}, matched ${res.totalMatched}, new ${res.totalNew}.`
        );
      } catch (err) {
        console.error('[scheduler] Nightly crawl failed:', err);
      }
    },
    { timezone: tz }
  );

  // Sleep/wake watchdog: every 15 minutes check if the laptop slept through the scheduled time
  wakeWatchdog = setInterval(() => {
    checkAndRunCatchup('wake-catchup').catch((err) => {
      console.error('[scheduler] Wake catch-up failed:', err.message);
    });
  }, 15 * 60 * 1000);

  if (runStartupCheck) {
    setTimeout(() => {
      checkAndRunCatchup('startup-catchup').catch((err) => {
        console.error('[scheduler] Startup catch-up failed:', err.message);
      });
    }, 3000);
  }

  const desc = describeCron(safeExpr, tz);
  console.log(`[scheduler] Nightly crawler armed: ${desc} (+ auto catch-up on laptop wake/start)`);
  return { active: true, cronExpression: safeExpr, timezone: tz, description: desc };
}

export function getSchedulerInfo() {
  const settings = getSettings();
  return {
    active: Boolean(settings.scheduleEnabled && scheduledTask),
    cronExpression: settings.cronExpression,
    timezone: settings.timezone,
    description: settings.scheduleEnabled
      ? describeCron(settings.cronExpression, settings.timezone)
      : 'Schedule paused',
  };
}
