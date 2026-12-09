import * as cheerio from 'cheerio';
import { fetchJson, sleep } from './http.js';

function stripHtml(html) {
  if (!html) return '';
  const $ = cheerio.load(`<div>${html}</div>`);
  return $('div').text().replace(/\s+/g, ' ').trim().slice(0, 900);
}

/**
 * Generic polite Shopify storefront JSON crawler (/products.json).
 * Works with Bargain Home Appliances, Lucky White Goods, NAVA Electronics,
 * Big Mama Deals, and any custom Shopify store added by the user.
 */
export async function crawlShopify(source) {
  const baseUrl = source.url.replace(/\/+$/, '');
  const results = [];
  const maxPages = 2; // Polite cap: up to 500 newest products per crawl

  for (let page = 1; page <= maxPages; page++) {
    const endpoint = `${baseUrl}/products.json?limit=250&page=${page}`;
    let data;
    try {
      data = await fetchJson(endpoint, { timeoutMs: 14000 });
    } catch (err) {
      if (page === 1) throw err;
      break;
    }

    const products = Array.isArray(data?.products) ? data.products : [];
    if (products.length === 0) break;

    for (const p of products) {
      const variants = Array.isArray(p.variants) ? p.variants : [];
      const activeVariant = variants.find((v) => v.available !== false && Number(v.price) > 0) || variants[0];
      if (!activeVariant) continue;

      const price = Number(activeVariant.price);
      if (!Number.isFinite(price) || price <= 0) continue;
      if (activeVariant.available === false) continue;

      const compareAt = activeVariant.compare_at_price ? Number(activeVariant.compare_at_price) : null;
      const tags = Array.isArray(p.tags)
        ? p.tags
        : typeof p.tags === 'string'
          ? p.tags.split(',').map((t) => t.trim()).filter(Boolean)
          : [];

      const lowerText = `${p.title} ${tags.join(' ')}`.toLowerCase();
      let condition = 'Clearance / New';
      if (lowerText.includes('refurbish')) condition = 'Refurbished';
      else if (lowerText.includes('second hand') || lowerText.includes('secondhand') || lowerText.includes('used')) condition = 'Second-Hand';
      else if (lowerText.includes('factory second') || lowerText.includes('scratch') || lowerText.includes('dent') || lowerText.includes('carton')) condition = 'Factory Second / Scratch & Dent';
      else if (lowerText.includes('brand new') || lowerText.includes('new')) condition = 'Brand New';

      const imageUrl = p.images?.[0]?.src || '';
      const description = stripHtml(p.body_html);

      results.push({
        sourceId: source.id,
        sourceName: source.name,
        externalId: `shopify-${p.id}`,
        title: String(p.title || '').trim(),
        description,
        price,
        compareAtPrice: compareAt && compareAt > price ? compareAt : null,
        condition,
        url: `${baseUrl}/products/${p.handle}`,
        imageUrl,
        location: source.location || 'Melbourne VIC',
        deliveryNote: source.deliveryNote || 'Delivery / pickup available',
        vendor: p.vendor || source.name,
        sourceCategory: p.product_type || '',
        tags,
      });
    }

    if (products.length < 250) break;
    await sleep(300);
  }

  return results;
}
