import * as cheerio from 'cheerio';
import { fetchText, sleep } from './http.js';

const OZBARGAIN_FEEDS = [
  { url: 'https://www.ozbargain.com.au/deals/feed', cat: 'deals' },
  { url: 'https://www.ozbargain.com.au/cat/electrical-electronics/feed', cat: 'electronics' },
  { url: 'https://www.ozbargain.com.au/cat/home-garden/feed', cat: 'home-garden' },
  { url: 'https://www.ozbargain.com.au/cat/sports-outdoors/feed', cat: 'sports-outdoors' },
];

function extractAudPrice(title) {
  // Match prices like $199, $1,299.00, $49.95 (avoiding "% off" or "save $50" when possible)
  const cleaned = String(title || '').replace(/save\s+\$[\d,.]+/gi, '').replace(/\$[\d,.]+\s*off/gi, '');
  const m = cleaned.replace(/,/g, '').match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  return m ? Number(m[1]) : null;
}

function stripHtml(html) {
  if (!html) return '';
  const $ = cheerio.load(`<div>${html}</div>`);
  return $('div').text().replace(/\s+/g, ' ').trim().slice(0, 800);
}

export function parseRssFeed(xml, source, defaultCategory = '') {
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];

  $('item, entry').each((_, el) => {
    const node = $(el);
    const title = node.find('title').first().text().trim();
    const link = node.find('link').first().text().trim() || node.find('link').first().attr('href') || '';
    const guid = node.find('guid, id').first().text().trim() || link;
    const rawDesc = node.find('description, summary, content').first().text();
    const description = stripHtml(rawDesc);

    // Try to extract thumbnail from ozb:meta, media:thumbnail, enclosure, or first img tag
    let imageUrl =
      node.find('ozb\\:meta').attr('image') ||
      node.find('media\\:thumbnail, media\\:content').attr('url') ||
      node.find('enclosure').attr('url') ||
      '';
    if (!imageUrl && rawDesc) {
      const imgMatch = rawDesc.match(/<img[^>]+src="([^"]+)"/i);
      if (imgMatch) imageUrl = imgMatch[1];
    }

    const categories = [];
    node.find('category').each((__, c) => {
      const txt = $(c).text().trim();
      if (txt) categories.push(txt);
    });
    if (defaultCategory) categories.push(defaultCategory);

    if (!title || !link) return;

    const price = extractAudPrice(title) ?? extractAudPrice(description.slice(0, 200));

    items.push({
      sourceId: source.id,
      sourceName: source.name,
      externalId: guid,
      title,
      description,
      price,
      compareAtPrice: null,
      condition: 'Deal / Retail Sale',
      url: link,
      imageUrl,
      location: source.location || 'Australia-wide',
      deliveryNote: source.deliveryNote || 'Check deal post for shipping / click & collect',
      vendor: source.name,
      sourceCategory: defaultCategory,
      tags: categories,
    });
  });

  return items;
}

export async function crawlOzBargain(source) {
  const seen = new Set();
  const all = [];

  for (let i = 0; i < OZBARGAIN_FEEDS.length; i++) {
    const feed = OZBARGAIN_FEEDS[i];
    try {
      const xml = await fetchText(feed.url, { timeoutMs: 12000, accept: 'application/rss+xml, application/xml, text/xml' });
      const parsed = parseRssFeed(xml, source, feed.cat);
      for (const item of parsed) {
        if (seen.has(item.url)) continue;
        seen.add(item.url);
        all.push(item);
      }
    } catch (err) {
      console.warn(`[ozbargain] Feed ${feed.cat} failed: ${err.message}`);
    }
    if (i < OZBARGAIN_FEEDS.length - 1) await sleep(200);
  }

  return all;
}

export async function crawlGenericRss(source) {
  const xml = await fetchText(source.url, { timeoutMs: 12000, accept: 'application/rss+xml, application/xml, text/xml' });
  return parseRssFeed(xml, source, 'rss');
}
