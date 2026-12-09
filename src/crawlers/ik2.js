import * as cheerio from 'cheerio';
import { fetchText, sleep } from './http.js';

const BASE_URL = 'https://www.ik2.com.au/IK2Store';

function parseIk2Pricing(rawTitle) {
  const clean = String(rawTitle || '').replace(/,/g, '');
  const wasNow = clean.match(/Was:\s*\$\s*(\d+(?:\.\d{1,2})?)\s*Now:\s*\$\s*(\d+(?:\.\d{1,2})?)/i);
  if (wasNow) {
    return {
      compareAtPrice: Number(wasNow[1]),
      price: Number(wasNow[2]),
      cleanTitle: String(rawTitle || '').replace(/\s*-\s*Was:\s*\$[\d,.]+\s*Now:\s*\$[\d,.]+\s*$/i, '').trim(),
    };
  }
  const m = clean.match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  return {
    compareAtPrice: null,
    price: m ? Number(m[1]) : null,
    cleanTitle: String(rawTitle || '').replace(/\s*-\s*\$[\d,]+(?:\.\d{1,2})?\s*$/, '').trim(),
  };
}

/**
 * Crawls IK2 Mitcham category pages relevant to the active watchlist.
 * Returns normalized raw listing candidates.
 */
export async function crawlIk2(source, watchItems) {
  const categorySet = new Set();
  for (const w of watchItems) {
    if (!w.active) continue;
    if (Array.isArray(w.ik2Categories) && w.ik2Categories.length) {
      w.ik2Categories.forEach((c) => categorySet.add(c));
    } else {
      categorySet.add('second-hand-miscellaneous');
    }
  }

  const categories = Array.from(categorySet);
  const results = [];
  const seenIds = new Set();

  for (let i = 0; i < categories.length; i++) {
    const cat = categories[i];
    const url = `${BASE_URL}/${cat}`;
    try {
      const html = await fetchText(url, { timeoutMs: 15000 });
      const $ = cheerio.load(html);

      $('a[id^="STK_ID_"]').each((_, el) => {
        const anchorId = $(el).attr('id') || '';
        const stkId = anchorId.replace('STK_ID_', '').trim();
        if (!stkId || seenIds.has(stkId)) return;

        const container = $(el).closest('div');
        const titleEl = container.find('p#itemTitle');
        const rawTitle = titleEl.text().replace(/\s+/g, ' ').trim();
        if (!rawTitle) return;

        const { price, compareAtPrice, cleanTitle } = parseIk2Pricing(rawTitle);
        const condText = container.find('#itemConDetail').text().replace(/\s+/g, ' ').trim();
        const condition = condText || 'Used (6-month IK2 warranty)';

        const itemUrl = `${BASE_URL}/Stock.aspx?STK_ID=${stkId}`;
        const imageUrl = `${BASE_URL}/Image.ashx?STK_ID=${stkId}&IMG_ID=1`;

        seenIds.add(stkId);
        results.push({
          sourceId: source.id,
          sourceName: source.name,
          externalId: `ik2-${stkId}`,
          title: cleanTitle,
          description: `${cleanTitle}. ${condition}. Licensed second-hand dealer in Mitcham (5 min from Blackburn) with 6-month warranty, free assembly, and flat-rate single-fee Melbourne delivery.`,
          price,
          compareAtPrice,
          condition,
          url: itemUrl,
          imageUrl,
          location: source.location || 'Mitcham VIC',
          deliveryNote: source.deliveryNote || 'Flat-rate delivery + free assembly + 6-month warranty',
          vendor: 'IK2 Mitcham',
          sourceCategory: cat.replace(/^second-hand-/, '').replace(/-/g, ' '),
          tags: [cat.replace(/^second-hand-/, '').replace(/-/g, ' '), condition],
        });
      });
    } catch (err) {
      console.warn(`[ik2] Failed category ${cat}: ${err.message}`);
    }

    if (i < categories.length - 1) {
      await sleep(250);
    }
  }

  return results;
}
