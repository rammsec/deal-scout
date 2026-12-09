import cron from 'node-cron';
import { getSettings } from './db.js';
import { runCrawl } from './crawlers/index.js';

let scheduledTask = null;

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

export function startOrReloadScheduler() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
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

  const desc = describeCron(safeExpr, tz);
  console.log(`[scheduler] Nightly crawler armed: ${desc}`);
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
