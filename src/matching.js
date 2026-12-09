/**
 * Smart matching & keyword generation for arbitrary user-defined watch items.
 * Handles both pre-seeded home items and any future items (soundbar, bike, coffee machine, etc.).
 */

const COMMON_SYNONYMS = {
  'move out': ['move out sale', 'move-out sale', 'moving sale', 'moveing sale', 'moving house', 'moving overseas', 'relocating', 'house clearance', 'everything must go'],
  'moving sale': ['moving sale', 'moveing sale', 'move out sale', 'moving house', 'moving overseas', 'relocating', 'house clearance', 'everything must go'],
  'moveing sale': ['moving sale', 'moveing sale', 'move out sale', 'moving house', 'house clearance', 'everything must go'],
  'garage sale': ['garage sale', 'estate sale', 'house clearance', 'everything must go'],
  'sound bar': ['soundbar', 'sound bar', 'dolby atmos bar', 'sonos beam', 'sonos arc'],
  soundbar: ['soundbar', 'sound bar', 'dolby atmos bar', 'sonos beam', 'sonos arc'],
  bike: ['bicycle', 'road bike', 'mountain bike', 'gravel bike', 'hybrid bike', 'e-bike', 'ebike', 'commuter bike'],
  bicycle: ['bicycle', 'road bike', 'mountain bike', 'gravel bike', 'hybrid bike', 'e-bike'],
  sofa: ['sofa', 'couch', 'lounge', 'chaise'],
  couch: ['couch', 'sofa', 'lounge', 'chaise'],
  fridge: ['fridge', 'refrigerator', 'top mount', 'bottom mount', 'french door'],
  desk: ['desk', 'work table', 'study desk', 'computer desk', 'standing desk'],
  'work table': ['desk', 'work table', 'study desk', 'computer desk', 'standing desk'],
  'work chair': ['office chair', 'ergonomic chair', 'desk chair', 'task chair', 'swivel chair'],
  'coffee machine': ['espresso', 'coffee machine', 'breville', 'delonghi coffee', 'barista'],
  monitor: ['monitor', '4k monitor', 'ultrawide', 'usb-c monitor', 'gaming monitor'],
};

const ACCESSORY_EXCLUSIONS_BY_HINT = {
  bike: ['bike rack', 'bike lock', 'bike light', 'helmet', 'pump', 'bottle cage', 'saddle bag', 'phone mount', 'exercise bike', 'spin bike', 'kids bike'],
  soundbar: ['wall mount', 'bracket', 'cable', 'remote only'],
  tv: ['tv unit', 'tv cabinet', 'wall mount', 'bracket', 'remote', 'antenna', 'cable'],
  fridge: ['bar fridge', 'mini fridge', 'magnet', 'filter', 'shelf only', 'camping'],
  washer: ['hose', 'cover', 'cleaner', 'pedestal', 'stacking kit'],
  dryer: ['hair dryer', 'stacking kit', 'vent kit', 'hose', 'lint filter'],
  vacuum: ['vacuum bag', 'bags', 'filter', 'battery only', 'charger', 'attachment', 'sealer'],
  bed: ['sheet', 'protector', 'quilt', 'doona', 'pillow', 'valance', 'blanket', 'linen'],
  desk: ['desk lamp', 'desk mat', 'organizer', 'organiser', 'tray', 'pad'],
  chair: ['chair mat', 'castor', 'wheel', 'cover', 'high chair'],
};

const IK2_CATEGORY_HINTS = [
  { pattern: /\b(bed|cot|mattress|ensemble)\b/i, cats: ['second-hand-beds'] },
  { pattern: /\b(fridge|refrigerator|freezer)\b/i, cats: ['second-hand-fridges'] },
  { pattern: /\b(wash|washing machine|washer)\b/i, cats: ['second-hand-washing-machines'] },
  { pattern: /\b(dryer|tumble)\b/i, cats: ['second-hand-dryers'] },
  { pattern: /\b(microwave)\b/i, cats: ['second-hand-microwaves'] },
  { pattern: /\b(sofa|couch|lounge|chaise)\b/i, cats: ['second-hand-sofas-and-couches'] },
  { pattern: /\b(desk|work table|study table)\b/i, cats: ['second-hand-desks'] },
  { pattern: /\b(chair|stool|armchair)\b/i, cats: ['second-hand-chairs'] },
  { pattern: /\b(tv unit|entertainment|media console)\b/i, cats: ['second-hand-entertainment-units'] },
  { pattern: /\b(dining table|coffee table|table)\b/i, cats: ['second-hand-dining-tables', 'second-hand-tables'] },
  { pattern: /\b(wardrobe|drawer|tallboy|bookshelf|shelf)\b/i, cats: ['second-hand-wardrobes', 'second-hand-chests-of-drawers', 'second-hand-storage-solutions'] },
];

export function inferWatchDefaults(name, userKeywords = [], userExcludes = []) {
  const lower = String(name || '').trim().toLowerCase();
  const keywords = new Set(
    (userKeywords || [])
      .map((k) => String(k).trim().toLowerCase())
      .filter(Boolean)
  );
  if (lower) keywords.add(lower);

  for (const [key, syns] of Object.entries(COMMON_SYNONYMS)) {
    if (lower.includes(key)) {
      syns.forEach((s) => keywords.add(s));
    }
  }

  const excludes = new Set(
    (userExcludes || [])
      .map((k) => String(k).trim().toLowerCase())
      .filter(Boolean)
  );
  const allTerms = [lower, ...keywords];
  for (const [hint, list] of Object.entries(ACCESSORY_EXCLUSIONS_BY_HINT)) {
    if (allTerms.some((t) => t.includes(hint))) {
      list.forEach((ex) => excludes.add(ex));
    }
  }

  const ik2Categories = new Set();
  for (const rule of IK2_CATEGORY_HINTS) {
    if (rule.pattern.test(lower)) {
      rule.cats.forEach((c) => ik2Categories.add(c));
    }
  }
  if (ik2Categories.size === 0) {
    ik2Categories.add('second-hand-miscellaneous');
  }

  return {
    keywords: Array.from(keywords),
    excludeKeywords: Array.from(excludes),
    ik2Categories: Array.from(ik2Categories),
  };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsTerm(text, term) {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  // Use word-boundary matching for short/alphanumeric terms to avoid false positives (e.g., "tv" inside "activity")
  const rx = new RegExp(`(^|[^a-z0-9])${escapeRegex(t)}($|[^a-z0-9])`, 'i');
  return rx.test(text);
}

/**
 * Determine whether a raw listing matches a watch item.
 * Returns { matched: boolean, matchedKeyword: string | null, confidence: number }
 */
export function matchListingToWatchItem(rawListing, watchItem) {
  if (!watchItem.active) return { matched: false, matchedKeyword: null, confidence: 0 };

  const title = String(rawListing.title || '').toLowerCase();
  const desc = String(rawListing.description || '').toLowerCase();
  const tags = Array.isArray(rawListing.tags) ? rawListing.tags.join(' ').toLowerCase() : '';
  const combined = `${title} ${tags} ${desc.slice(0, 600)}`;

  // Check exclusions first (mainly against title + tags so a description mentioning "no hose included" isn't falsely excluded)
  const titleAndTags = `${title} ${tags}`;
  for (const ex of watchItem.excludeKeywords || []) {
    if (containsTerm(titleAndTags, ex)) {
      return { matched: false, matchedKeyword: null, confidence: 0 };
    }
  }

  // Price floor check to avoid $5 accessories
  if (
    typeof rawListing.price === 'number' &&
    rawListing.price > 0 &&
    typeof watchItem.minPrice === 'number' &&
    watchItem.minPrice > 0 &&
    rawListing.price < watchItem.minPrice * 0.5
  ) {
    return { matched: false, matchedKeyword: null, confidence: 0 };
  }

  // Soft ceiling: allow up to 1.6x maxPrice so AI can still show slightly-over-budget gems (scored lower),
  // but reject wild $5,000 commercial items when budget is $300.
  if (
    typeof rawListing.price === 'number' &&
    rawListing.price > 0 &&
    typeof watchItem.maxPrice === 'number' &&
    watchItem.maxPrice > 0 &&
    rawListing.price > watchItem.maxPrice * 1.65
  ) {
    return { matched: false, matchedKeyword: null, confidence: 0 };
  }

  // Strong match in title
  for (const kw of watchItem.keywords || []) {
    if (containsTerm(title, kw)) {
      return { matched: true, matchedKeyword: kw, confidence: 1.0 };
    }
  }

  // Secondary match in tags or category (requires source category alignment or multi-word keyword)
  for (const kw of watchItem.keywords || []) {
    if (kw.length >= 5 && containsTerm(`${tags} ${rawListing.sourceCategory || ''}`, kw)) {
      return { matched: true, matchedKeyword: kw, confidence: 0.85 };
    }
  }

  // Description match: always allowed for keyword/sale searches, or for multi-word product keywords
  const isKeywordSearch = watchItem.searchType === 'keyword';
  for (const kw of watchItem.keywords || []) {
    if ((isKeywordSearch || kw.includes(' ')) && containsTerm(combined, kw)) {
      return { matched: true, matchedKeyword: kw, confidence: isKeywordSearch ? 0.9 : 0.7 };
    }
  }

  return { matched: false, matchedKeyword: null, confidence: 0 };
}

/**
 * Generates clean external deep-search URLs for login-gated / bot-protected marketplaces
 * (Facebook Marketplace, Gumtree AU, eBay AU) tailored to Blackburn VIC.
 */
export function buildExternalSearchLinks(watchItem, suburb = 'Blackburn VIC 3130') {
  const query =
    watchItem.searchType === 'keyword' && watchItem.keywords?.length
      ? watchItem.keywords[0]
      : watchItem.name.replace(/\s*\(.*?\)\s*/g, '').trim();
  const q = encodeURIComponent(query);
  const maxP = watchItem.maxPrice ? `&maxPrice=${Math.round(watchItem.maxPrice)}` : '';
  const gumtreeQuery = encodeURIComponent(query.toLowerCase());

  return [
    {
      name: 'Facebook Marketplace (Melbourne East)',
      url: `https://www.facebook.com/marketplace/melbourne/search/?query=${q}${maxP}&sortBy=creation_time_descend`,
      badge: 'FB',
    },
    {
      name: 'Gumtree (Melbourne)',
      url: `https://www.gumtree.com.au/s-melbourne/${gumtreeQuery}/k0l3001317`,
      badge: 'GT',
    },
    {
      name: 'Gumtree Moving Sales',
      url: `https://www.gumtree.com.au/s-home-garden/melbourne/moving+house+sale/k0c18397l3001317`,
      badge: 'MS',
    },
    {
      name: 'eBay AU (Used / Nearby)',
      url: `https://www.ebay.com.au/sch/i.html?_nkw=${q}&LH_ItemCondition=3000&LH_PrefLoc=1&_sop=10`,
      badge: 'EB',
    },
  ];
}
