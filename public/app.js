const appState = {
  settings: null,
  aiStatus: null,
  scheduler: null,
  crawlStatus: { running: false },
  sources: [],
  watchItems: [],
  listings: [],
  crawlRuns: [],

  selectedWatchId: 'all',
  activeTab: 'active', // 'active' | 'top' | 'interested' | 'hidden'
  sourceFilter: 'fb-marketplace-brightdata',
  sortBy: 'score',
  searchQuery: '',
  visibleCount: 36,
  staticMode: false,
};

const PAGE_SIZE = 36;
const LOCAL_OVERRIDES_KEY = 'dealscout_static_overrides_v1';

let pollTimer = null;
let toastTimer = null;

function readLocalOverrides() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_OVERRIDES_KEY) || '{}');
  } catch {
    return {};
  }
}

function writeLocalOverrides(overrides) {
  try {
    localStorage.setItem(LOCAL_OVERRIDES_KEY, JSON.stringify(overrides));
  } catch {
    // ignore quota errors
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPrice(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 'Check post';
  return `$${val.toLocaleString('en-AU', { maximumFractionDigits: 0 })}`;
}

function formatRelative(iso) {
  if (!iso) return '';
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

function tierLabel(tier) {
  if (tier === 'great') return 'Great Deal';
  if (tier === 'good') return 'Solid Pick';
  if (tier === 'fair') return 'Fair';
  return 'Pass';
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

async function api(url, opts = {}) {
  if (appState.staticMode) {
    throw new Error('Static Pages mode: Interested/Hide/Notes save locally; edit watchlist in GitHub or run locally to crawl.');
  }
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function loadState() {
  let data;
  try {
    data = await api('/api/state');
    appState.staticMode = false;
  } catch {
    // Fallback for GitHub Pages / Cloudflare Pages static hosting
    const res = await fetch('./data/state.json');
    if (!res.ok) throw new Error('Unable to load DealScout state');
    data = await res.json();
    appState.staticMode = true;
    const overrides = readLocalOverrides();
    for (const l of data.listings || []) {
      if (overrides[l.id]) {
        Object.assign(l, overrides[l.id]);
      }
    }
  }

  appState.settings = data.settings;
  appState.aiStatus = data.aiStatus;
  appState.scheduler = data.scheduler;
  appState.crawlStatus = data.crawlStatus || { running: false };
  appState.sources = data.sources || [];
  appState.watchItems = data.watchItems || [];
  appState.listings = data.listings || [];
  appState.crawlRuns = data.crawlRuns || [];

  // Reset selectedWatchId if deleted
  if (
    appState.selectedWatchId !== 'all' &&
    !appState.watchItems.some((w) => w.id === appState.selectedWatchId)
  ) {
    appState.selectedWatchId = 'all';
  }

  renderAll();
  syncCrawlPolling();
}

function syncCrawlPolling() {
  const banner = document.getElementById('crawl-banner');
  const crawlBtn = document.getElementById('btn-crawl-now');

  if (appState.crawlStatus?.running) {
    banner.classList.remove('hidden');
    crawlBtn.disabled = true;
    crawlBtn.querySelector('.btn-label').textContent = 'Crawling...';

    const { currentSource, sourcesCompleted, sourcesTotal, matchedCount, newCount } = appState.crawlStatus;
    const pct = sourcesTotal > 0 ? Math.max(10, Math.round((sourcesCompleted / sourcesTotal) * 100)) : 20;
    document.getElementById('crawl-progress-bar').style.width = `${pct}%`;
    document.getElementById('crawl-banner-text').textContent =
      `Crawling ${currentSource || 'sources'} (${sourcesCompleted}/${sourcesTotal}) · ${matchedCount} matches (${newCount} new)`;

    if (!pollTimer) {
      pollTimer = setInterval(async () => {
        try {
          const st = await api('/api/crawl/status');
          appState.crawlStatus = st.crawlStatus;
          if (!st.crawlStatus.running) {
            clearInterval(pollTimer);
            pollTimer = null;
            await loadState();
            const last = st.lastRun;
            if (last) {
              showToast(`Crawl done: ${last.totalMatched} matches (${last.totalNew} new)`);
            }
          } else {
            syncCrawlPolling();
          }
        } catch {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 1500);
    }
  } else {
    banner.classList.add('hidden');
    crawlBtn.disabled = false;
    crawlBtn.querySelector('.btn-label').textContent = 'Crawl Now';
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }
}

function getWatchMap() {
  const map = new Map();
  for (const w of appState.watchItems) map.set(w.id, w);
  return map;
}

function getScopedListings() {
  return appState.listings.filter((l) => {
    if (appState.selectedWatchId !== 'all' && l.watchItemId !== appState.selectedWatchId) {
      return false;
    }
    if (appState.sourceFilter !== 'all' && l.sourceId !== appState.sourceFilter) {
      return false;
    }
    return true;
  });
}

function getFilteredListings() {
  const q = appState.searchQuery.trim().toLowerCase();
  const scoped = getScopedListings();

  const filtered = scoped.filter((l) => {
    if (appState.activeTab === 'active' && l.status === 'hidden') return false;
    if (appState.activeTab === 'top' && (l.status === 'hidden' || (l.ai?.score || 0) < 75)) return false;
    if (appState.activeTab === 'interested' && l.status !== 'interested') return false;
    if (appState.activeTab === 'hidden' && l.status !== 'hidden') return false;

    if (q) {
      const hay = `${l.title} ${l.description} ${l.sourceName} ${l.condition} ${l.userNote || ''} ${l.ai?.summary || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    // Always float interested items slightly or follow strict sort
    if (appState.sortBy === 'price-asc') {
      return (a.price ?? 999999) - (b.price ?? 999999);
    }
    if (appState.sortBy === 'price-desc') {
      return (b.price ?? -1) - (a.price ?? -1);
    }
    if (appState.sortBy === 'newest') {
      return new Date(b.firstSeenAt).getTime() - new Date(a.firstSeenAt).getTime();
    }
    // Default: AI score high -> low, tie-break lowest price
    const diff = (b.ai?.score ?? 0) - (a.ai?.score ?? 0);
    if (diff !== 0) return diff;
    return (a.price ?? 999999) - (b.price ?? 999999);
  });

  return filtered;
}

function renderTopbar() {
  document.getElementById('suburb-label').textContent = appState.settings?.suburb || 'Blackburn VIC 3130';
  document.getElementById('schedule-text').textContent = appState.scheduler?.description || 'Nightly at 2:00 AM';
  const dot = document.getElementById('schedule-dot');
  dot.classList.toggle('paused', !appState.scheduler?.active);
}

function renderSidebar() {
  const container = document.getElementById('watch-list');
  const sourceMatches = appState.listings.filter(
    (l) => l.status !== 'hidden' && (appState.sourceFilter === 'all' || l.sourceId === appState.sourceFilter)
  );
  const interestedTotal = sourceMatches.filter((l) => l.status === 'interested').length;

  let html = `
    <div class="watch-row ${appState.selectedWatchId === 'all' ? 'selected' : ''}" data-select-watch="all">
      <div class="watch-row-top">
        <div class="watch-row-main">
          <div class="watch-row-title">All Watched Items</div>
          <div class="watch-row-meta">${appState.watchItems.filter((w) => w.active).length} active crawls · ${interestedTotal} interested</div>
        </div>
        <div class="watch-row-right">
          <span class="count-pill">${sourceMatches.length}</span>
        </div>
      </div>
    </div>
  `;

  for (const item of appState.watchItems) {
    const matches = sourceMatches.filter((l) => l.watchItemId === item.id);
    const interested = matches.filter((l) => l.status === 'interested').length;
    const isSelected = appState.selectedWatchId === item.id;

    html += `
      <div class="watch-row ${isSelected ? 'selected' : ''} ${item.active ? '' : 'paused'}" data-select-watch="${esc(item.id)}">
        <div class="watch-row-top">
          <div class="watch-row-main">
            <div class="watch-row-title">
              <span>${esc(item.name)}</span>
              ${item.searchType === 'keyword' ? '<span class="watch-tag">Keyword</span>' : ''}
              ${item.optional ? '<span class="watch-tag">Opt</span>' : ''}
              ${!item.active ? '<span class="watch-tag">Paused</span>' : ''}
            </div>
            <div class="watch-row-meta">
              <span>${item.maxPrice ? `Max ${formatPrice(item.maxPrice)}` : 'Any budget'}</span>
              ${item.quantity > 1 ? `<span>· Qty ${item.quantity}</span>` : ''}
            </div>
          </div>
          <div class="watch-row-right">
            <span class="count-pill ${interested > 0 ? 'has-interested' : ''}" title="${interested} interested / ${matches.length} matches">
              ${interested > 0 ? `★${interested} · ` : ''}${matches.length}
            </span>
          </div>
        </div>
        <div class="watch-row-actions">
          <button class="btn btn-ghost btn-sm" type="button" data-action="crawl-item" data-id="${esc(item.id)}" title="Crawl this item now">↻ Crawl</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="toggle-watch" data-id="${esc(item.id)}" title="${item.active ? 'Pause crawl' : 'Resume crawl'}">${item.active ? '⏸ Pause' : '▶ Resume'}</button>
          <button class="btn btn-ghost btn-sm" type="button" data-action="edit-watch" data-id="${esc(item.id)}" title="Edit item">✎ Edit</button>
          <button class="btn btn-danger-ghost btn-sm" type="button" data-action="delete-watch" data-id="${esc(item.id)}" title="Remove product crawl">✕</button>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;
}

function renderContextBar() {
  const bar = document.getElementById('item-context-bar');
  if (appState.selectedWatchId === 'all') {
    bar.classList.add('hidden');
    return;
  }

  const item = appState.watchItems.find((w) => w.id === appState.selectedWatchId);
  if (!item) {
    bar.classList.add('hidden');
    return;
  }

  bar.classList.remove('hidden');
  document.getElementById('context-title').textContent = item.name;
  const budgetEl = document.getElementById('context-budget');
  budgetEl.textContent = item.maxPrice ? `Target ≤ ${formatPrice(item.maxPrice)}` : 'Flexible budget';
  const qtyEl = document.getElementById('context-qty');
  qtyEl.textContent = item.optional ? `Optional · Qty ${item.quantity}` : `Qty ${item.quantity}`;
  document.getElementById('context-notes').textContent =
    item.notes || `Keywords: ${(item.keywords || []).join(', ')}`;

  const extEl = document.getElementById('context-external-links');
  extEl.innerHTML = (item.externalLinks || [])
    .map(
      (link) => `
      <a class="ext-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">
        <span>${esc(link.name)}</span>
        <span aria-hidden="true">↗</span>
      </a>`
    )
    .join('');
}

function renderFiltersAndCounts() {
  const scoped = getScopedListings();
  const activeCount = scoped.filter((l) => l.status !== 'hidden').length;
  const topCount = scoped.filter((l) => l.status !== 'hidden' && (l.ai?.score || 0) >= 75).length;
  const interestedCount = scoped.filter((l) => l.status === 'interested').length;
  const hiddenCount = scoped.filter((l) => l.status === 'hidden').length;

  document.getElementById('count-active').textContent = activeCount;
  document.getElementById('count-top').textContent = topCount;
  document.getElementById('count-interested').textContent = interestedCount;
  document.getElementById('count-hidden').textContent = hiddenCount;

  document.querySelectorAll('#status-tabs .tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === appState.activeTab);
  });

  // Source filter dropdown (Facebook Marketplace first, then All Sources & shops)
  const select = document.getElementById('source-filter');
  const prev = appState.sourceFilter;
  const sourceOptions = new Map();
  const fbSrc = appState.sources.find((s) => s.id === 'fb-marketplace-brightdata');
  if (fbSrc) sourceOptions.set(fbSrc.id, 'Facebook Marketplace (Private Move-Outs)');
  for (const s of appState.sources) {
    if (!sourceOptions.has(s.id)) sourceOptions.set(s.id, s.name);
  }
  for (const l of appState.listings) {
    if (!sourceOptions.has(l.sourceId)) sourceOptions.set(l.sourceId, l.sourceName);
  }

  const fbOption = sourceOptions.has('fb-marketplace-brightdata')
    ? `<option value="fb-marketplace-brightdata">${esc(sourceOptions.get('fb-marketplace-brightdata'))}</option>`
    : '';
  const otherOptions = Array.from(sourceOptions.entries())
    .filter(([id]) => id !== 'fb-marketplace-brightdata')
    .map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`)
    .join('');

  select.innerHTML = `${fbOption}<option value="all">All Sources (inc. Shops)</option>${otherOptions}`;
  select.value = prev === 'all' || sourceOptions.has(prev) ? prev : 'all';
}

function renderListings() {
  const grid = document.getElementById('listings-grid');
  const empty = document.getElementById('empty-state');
  const loadMoreWrap = document.getElementById('load-more-wrap');
  const loadMoreBtn = document.getElementById('btn-load-more');
  const stats = document.getElementById('stats-strip');
  const watchMap = getWatchMap();
  const items = getFilteredListings();

  const lastRun = appState.crawlRuns[0];
  const visibleItems = items.slice(0, appState.visibleCount);
  const showingText =
    items.length > visibleItems.length
      ? `Showing <strong>${visibleItems.length}</strong> of <strong>${items.length}</strong> listings`
      : `Showing <strong>${items.length}</strong> listing${items.length === 1 ? '' : 's'}`;

  stats.innerHTML = `
    <span>${showingText} · Rated by <strong>${esc(appState.aiStatus?.activeProvider || 'local')}</strong> AI engine</span>
    <span>${lastRun ? `Last crawl ${formatRelative(lastRun.finishedAt)} (${lastRun.totalScanned} scanned, ${lastRun.totalNew} new)` : 'No crawl run yet — click "Crawl Now" to fetch live Melbourne deals'}</span>
  `;

  if (items.length === 0) {
    grid.innerHTML = '';
    loadMoreWrap.classList.add('hidden');
    empty.classList.remove('hidden');
    const titleEl = document.getElementById('empty-title');
    const descEl = document.getElementById('empty-desc');
    const btnEl = document.getElementById('btn-empty-crawl');

    if (appState.activeTab === 'interested') {
      titleEl.textContent = 'No interested listings yet';
      descEl.textContent = 'Click "Interested" on any listing card to build your shortlist here.';
      btnEl.classList.add('hidden');
    } else if (appState.activeTab === 'hidden') {
      titleEl.textContent = 'No hidden listings';
      descEl.textContent = 'Listings you hide from the feed will appear here in case you want to restore them.';
      btnEl.classList.add('hidden');
    } else {
      titleEl.textContent = appState.listings.length === 0 ? 'Ready for your first crawl' : 'No matching listings in this view';
      descEl.textContent =
        appState.listings.length === 0
          ? 'Click below to scan IK2 Mitcham, Melbourne factory-second outlets, and OzBargain for your watchlist.'
          : 'Try switching tabs, clearing your search filter, or running a fresh crawl.';
      btnEl.classList.remove('hidden');
    }
    return;
  }

  empty.classList.add('hidden');

  if (items.length > visibleItems.length) {
    const remaining = items.length - visibleItems.length;
    loadMoreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} remaining)`;
    loadMoreWrap.classList.remove('hidden');
  } else {
    loadMoreWrap.classList.add('hidden');
  }

  grid.innerHTML = visibleItems
    .map((l) => {
      const watch = watchMap.get(l.watchItemId);
      const ai = l.ai || { score: 50, tier: 'fair', summary: 'Not scored yet.', pros: [], cons: [] };
      const isInterested = l.status === 'interested';
      const isHidden = l.status === 'hidden';
      const prevPrice = l.priceHistory?.length ? l.priceHistory[l.priceHistory.length - 1].price : null;
      const dropped = prevPrice && l.price && l.price < prevPrice;

      const mediaHtml = l.imageUrl
        ? `<img src="${esc(l.imageUrl)}" alt="${esc(l.title)}" loading="lazy" onerror="this.remove();" />`
        : `<div class="card-media-fallback">${esc(l.sourceName)}</div>`;

      const pointsHtml = [
        ...(ai.pros || []).slice(0, 3).map((p) => `<li class="pro">+ ${esc(p)}</li>`),
        ...(ai.cons || []).slice(0, 2).map((c) => `<li class="con">− ${esc(c)}</li>`),
      ].join('');

      return `
        <article class="listing-card ${isInterested ? 'is-interested' : ''}" data-listing-id="${esc(l.id)}">
          <div class="card-media">
            ${mediaHtml}
            <div class="score-badge tier-${esc(ai.tier)}">
              <span class="score-num">${ai.score}</span>
              <span>${tierLabel(ai.tier)}</span>
            </div>
            ${dropped ? `<span class="drop-badge">↓ Was ${formatPrice(prevPrice)}</span>` : ''}
          </div>

          <div class="card-body">
            <div class="card-meta-row">
              <span class="watch-chip">${esc(watch?.name || 'Watched Item')}</span>
              <span>${esc(l.sourceName)} · ${formatRelative(l.firstSeenAt)}</span>
            </div>

            <div class="card-title-price">
              <h3 class="card-title">
                <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.title)}</a>
              </h3>
              <div class="price-block">
                <span class="price-now">${formatPrice(l.price)}</span>
                ${l.compareAtPrice ? `<span class="price-rrp">${formatPrice(l.compareAtPrice)}</span>` : ''}
              </div>
            </div>

            <div class="card-submeta">
              <span>${esc(l.condition)}</span>
              ${l.location ? `<span>· ${esc(l.location)}</span>` : ''}
            </div>

            <div class="ai-verdict">
              <p class="ai-summary">${esc(ai.summary)}</p>
              ${pointsHtml ? `<ul class="ai-points">${pointsHtml}</ul>` : ''}
            </div>

            ${
              isInterested
                ? `
                <div class="user-note-box">
                  <input class="input" type="text" data-note-input="${esc(l.id)}" value="${esc(l.userNote || '')}" placeholder="Add your note (e.g., check width, call Mitcham)..." />
                  <button class="btn btn-secondary btn-sm" type="button" data-action="save-note" data-id="${esc(l.id)}">Save</button>
                </div>`
                : ''
            }
          </div>

          <div class="card-footer">
            <div class="card-footer-left">
              <button class="btn btn-sm btn-interested ${isInterested ? 'active' : ''}" type="button" data-action="toggle-interested" data-id="${esc(l.id)}">
                ${isInterested ? '★ Interested' : '☆ Interested'}
              </button>
              <button class="btn btn-sm btn-ghost" type="button" data-action="${isHidden ? 'restore-listing' : 'hide-listing'}" data-id="${esc(l.id)}">
                ${isHidden ? 'Restore' : 'Hide'}
              </button>
            </div>
            <a class="btn btn-sm btn-primary" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">
              View Post ↗
            </a>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderSettingsModal() {
  if (!appState.settings) return;
  document.getElementById('setting-suburb').value = appState.settings.suburb || '';
  document.getElementById('setting-tz').value = appState.settings.timezone || 'Australia/Melbourne';
  document.getElementById('setting-ai').value = appState.settings.aiProvider || 'local';
  document.getElementById('setting-schedule-enabled').checked = appState.settings.scheduleEnabled !== false;

  // Convert cron "M H * * *" to HH:MM
  const parts = String(appState.settings.cronExpression || '0 2 * * *').split(/\s+/);
  if (parts.length === 5 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    document.getElementById('setting-time').value = `${parts[1].padStart(2, '0')}:${parts[0].padStart(2, '0')}`;
  }

  const ai = appState.aiStatus || {};
  document.getElementById('ai-provider-hint').textContent =
    `Status: Gemini API key ${ai.geminiConfigured ? 'detected ✓' : 'not set in .env'} · OpenAI API key ${ai.openaiConfigured ? 'detected ✓' : 'not set in .env'} · Built-in Local Scorer always ready.`;

  // Render sources
  const srcList = document.getElementById('sources-list');
  srcList.innerHTML = appState.sources
    .map(
      (s) => `
      <div class="source-item">
        <div class="source-item-info">
          <strong>${esc(s.name)}</strong> <span class="watch-tag">${esc(s.type)}</span>
          <small>${esc(s.location)} · ${esc(s.url)}</small>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <label class="checkbox-label">
            <input type="checkbox" data-toggle-source="${esc(s.id)}" ${s.enabled ? 'checked' : ''} />
            <span>Active</span>
          </label>
          ${!s.builtIn ? `<button class="icon-btn danger" type="button" data-delete-source="${esc(s.id)}" title="Delete source">✕</button>` : ''}
        </div>
      </div>`
    )
    .join('');

  // Render recent runs
  const runsEl = document.getElementById('crawl-runs-list');
  if (!appState.crawlRuns.length) {
    runsEl.innerHTML = `<p class="helper-note">No crawl history yet.</p>`;
  } else {
    runsEl.innerHTML = appState.crawlRuns
      .slice(0, 6)
      .map(
        (r) => `
        <div class="run-item">
          <div class="source-item-info">
            <strong>${esc(r.trigger.toUpperCase())} crawl · ${formatRelative(r.finishedAt)}</strong>
            <small>Scanned ${r.totalScanned} items · ${r.totalMatched} matches · ${r.totalNew} new · ${(r.durationMs / 1000).toFixed(1)}s</small>
          </div>
          <span class="count-pill">${r.totalNew} new</span>
        </div>`
      )
      .join('');
  }
}

function renderAll() {
  renderTopbar();
  renderSidebar();
  renderContextBar();
  renderFiltersAndCounts();
  renderListings();
}

// Modal helpers
function openWatchModal(item = null) {
  const dialog = document.getElementById('modal-watch');
  document.getElementById('modal-watch-title').textContent = item ? `Edit "${item.name}"` : 'Add Item or Keyword to Watch';
  document.getElementById('watch-id').value = item?.id || '';
  document.getElementById('watch-name').value = item?.name || '';
  document.getElementById('watch-search-type').value = item?.searchType === 'keyword' ? 'keyword' : 'product';
  document.getElementById('watch-max-price').value = item?.maxPrice ?? '';
  document.getElementById('watch-min-price').value = item?.minPrice ?? '';
  document.getElementById('watch-qty').value = item?.quantity ?? 1;
  document.getElementById('watch-keywords').value = item ? (item.keywords || []).join(', ') : '';
  document.getElementById('watch-excludes').value = item ? (item.excludeKeywords || []).join(', ') : '';
  document.getElementById('watch-notes').value = item?.notes || '';
  document.getElementById('watch-optional').checked = Boolean(item?.optional);
  document.getElementById('watch-crawl-now-wrap').classList.toggle('hidden', Boolean(item));
  document.getElementById('watch-crawl-now').checked = true;
  document.getElementById('btn-save-watch').textContent = item ? 'Save Changes' : 'Add & Start Crawling';
  dialog.showModal();
}

function saveListingOverride(listing, patch) {
  Object.assign(listing, patch);
  const overrides = readLocalOverrides();
  overrides[listing.id] = { ...(overrides[listing.id] || {}), ...patch };
  writeLocalOverrides(overrides);
}

function openImportModal() {
  const select = document.getElementById('import-watch-item');
  select.innerHTML = appState.watchItems
    .map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`)
    .join('');
  if (appState.selectedWatchId !== 'all') {
    select.value = appState.selectedWatchId;
  }
  document.getElementById('import-location').value = appState.settings?.suburb || 'Blackburn VIC 3130';

  const endpoint = `${window.location.origin}/api/listings/import-batch`;
  const bmCode = `javascript:(()=>{const seen=new Set(),items=[];document.querySelectorAll('a[href*="/marketplace/item/"]').forEach(a=>{const url=a.href.split('?')[0];if(seen.has(url))return;seen.add(url);const lines=(a.innerText||'').split('\\n').map(s=>s.trim()).filter(Boolean);const price=lines.find(l=>/^\\$|^AU\\$|^Free$/i.test(l))||'';const title=lines.find(l=>l!==price&&l.length>3)||lines[0]||'';const loc=lines.find(l=>/,\\s*(VIC|NSW|QLD|AU)/i.test(l))||'Melbourne, VIC';const img=a.querySelector('img')?.src||'';if(title)items.push({title,price,location:loc,url,imageUrl:img});});if(!items.length){alert('No Facebook Marketplace items visible on this page.');return;}fetch(${JSON.stringify(endpoint)},{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({items})}).then(r=>r.json()).then(d=>alert('DealScout imported '+d.added+' new listings ('+d.updated+' already in DB).')).catch(e=>alert('Make sure DealScout is running locally on '+${JSON.stringify(window.location.origin)}+' ('+e.message+')'));})();`;
  const bmLink = document.getElementById('bookmarklet-link');
  if (bmLink) bmLink.href = bmCode;

  document.getElementById('modal-import').showModal();
}

async function triggerCrawl(watchItemId = null) {
  try {
    const res = await api('/api/crawl', {
      method: 'POST',
      body: JSON.stringify({ watchItemId, async: true }),
    });
    appState.crawlStatus = res.crawlStatus || { running: true, currentSource: 'Starting...', sourcesCompleted: 0, sourcesTotal: 1, matchedCount: 0, newCount: 0 };
    syncCrawlPolling();
    showToast(watchItemId ? 'Crawling selected item...' : 'Full crawl started...');
  } catch (err) {
    showToast(err.message);
  }
}

// Event Wiring
document.addEventListener('click', async (e) => {
  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) {
    document.getElementById(closeBtn.dataset.close)?.close();
    return;
  }

  // Sidebar watch item actions
  const actionBtn = e.target.closest('[data-action]');
  if (actionBtn) {
    e.stopPropagation();
    const { action, id } = actionBtn.dataset;
    try {
      if (action === 'crawl-item') {
        await triggerCrawl(id);
      } else if (action === 'toggle-watch') {
        const item = appState.watchItems.find((w) => w.id === id);
        if (!item) return;
        await api(`/api/watch-items/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ active: !item.active }),
        });
        showToast(item.active ? `Paused crawl for "${item.name}"` : `Resumed crawl for "${item.name}"`);
        await loadState();
      } else if (action === 'edit-watch') {
        const item = appState.watchItems.find((w) => w.id === id);
        if (item) openWatchModal(item);
      } else if (action === 'delete-watch') {
        const item = appState.watchItems.find((w) => w.id === id);
        if (!item) return;
        if (!confirm(`Stop crawling and remove "${item.name}"? (Any listings you marked Interested will be kept.)`)) return;
        await api(`/api/watch-items/${encodeURIComponent(id)}`, { method: 'DELETE' });
        showToast(`Removed "${item.name}" from crawl`);
        await loadState();
      } else if (action === 'toggle-interested') {
        const listing = appState.listings.find((l) => l.id === id);
        if (!listing) return;
        const nextStatus = listing.status === 'interested' ? 'new' : 'interested';
        if (appState.staticMode) {
          saveListingOverride(listing, { status: nextStatus });
        } else {
          const { listing: updated } = await api(`/api/listings/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus }),
          });
          Object.assign(listing, updated);
        }
        renderAll();
        showToast(nextStatus === 'interested' ? 'Marked as Interested ★' : 'Removed from Interested');
      } else if (action === 'hide-listing' || action === 'restore-listing') {
        const listing = appState.listings.find((l) => l.id === id);
        if (!listing) return;
        const nextStatus = action === 'hide-listing' ? 'hidden' : 'new';
        if (appState.staticMode) {
          saveListingOverride(listing, { status: nextStatus });
        } else {
          const { listing: updated } = await api(`/api/listings/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextStatus }),
          });
          Object.assign(listing, updated);
        }
        renderAll();
        showToast(nextStatus === 'hidden' ? 'Listing hidden (find it anytime under Hidden)' : 'Listing restored');
      } else if (action === 'save-note') {
        const input = document.querySelector(`[data-note-input="${CSS.escape(id)}"]`);
        const listing = appState.listings.find((l) => l.id === id);
        if (appState.staticMode && listing) {
          saveListingOverride(listing, { userNote: input?.value || '' });
        } else {
          const { listing: updated } = await api(`/api/listings/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ userNote: input?.value || '' }),
          });
          if (listing) Object.assign(listing, updated);
        }
        showToast('Note saved');
      }
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  // Delete custom source
  const delSrc = e.target.closest('[data-delete-source]');
  if (delSrc) {
    try {
      await api(`/api/sources/${encodeURIComponent(delSrc.dataset.deleteSource)}`, { method: 'DELETE' });
      await loadState();
      renderSettingsModal();
      showToast('Custom source removed');
    } catch (err) {
      showToast(err.message);
    }
    return;
  }

  // Select watch item in sidebar
  const watchRow = e.target.closest('[data-select-watch]');
  if (watchRow) {
    appState.selectedWatchId = watchRow.dataset.selectWatch;
    appState.visibleCount = PAGE_SIZE;
    renderAll();
    return;
  }

  // Status tabs
  const tabBtn = e.target.closest('#status-tabs .tab');
  if (tabBtn) {
    appState.activeTab = tabBtn.dataset.tab;
    appState.visibleCount = PAGE_SIZE;
    renderFiltersAndCounts();
    renderListings();
  }
});

// Toggle source enabled checkbox
document.addEventListener('change', async (e) => {
  const toggleSrc = e.target.closest('[data-toggle-source]');
  if (toggleSrc) {
    try {
      await api(`/api/sources/${encodeURIComponent(toggleSrc.dataset.toggleSource)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: toggleSrc.checked }),
      });
      await loadState();
      renderSettingsModal();
    } catch (err) {
      showToast(err.message);
    }
  }
});

document.getElementById('btn-load-more').addEventListener('click', () => {
  appState.visibleCount += PAGE_SIZE;
  renderListings();
});

document.getElementById('watch-crawl-now').addEventListener('change', (e) => {
  if (!document.getElementById('watch-id').value) {
    document.getElementById('btn-save-watch').textContent = e.target.checked
      ? 'Add & Start Crawling'
      : 'Add to Watchlist';
  }
});

document.getElementById('btn-add-watch').addEventListener('click', () => openWatchModal(null));
document.getElementById('btn-crawl-now').addEventListener('click', () => triggerCrawl(null));
document.getElementById('btn-empty-crawl').addEventListener('click', () =>
  triggerCrawl(appState.selectedWatchId === 'all' ? null : appState.selectedWatchId)
);
document.getElementById('btn-context-crawl').addEventListener('click', () =>
  triggerCrawl(appState.selectedWatchId === 'all' ? null : appState.selectedWatchId)
);
document.getElementById('btn-context-edit').addEventListener('click', () => {
  const item = appState.watchItems.find((w) => w.id === appState.selectedWatchId);
  if (item) openWatchModal(item);
});
document.getElementById('btn-open-import').addEventListener('click', openImportModal);

const openSettings = () => {
  renderSettingsModal();
  document.getElementById('modal-settings').showModal();
};
document.getElementById('btn-open-settings').addEventListener('click', openSettings);
document.getElementById('schedule-pill').addEventListener('click', openSettings);

// Search / filter / sort controls
document.getElementById('search-input').addEventListener('input', (e) => {
  appState.searchQuery = e.target.value;
  appState.visibleCount = PAGE_SIZE;
  renderListings();
});
document.getElementById('source-filter').addEventListener('change', (e) => {
  appState.sourceFilter = e.target.value;
  appState.visibleCount = PAGE_SIZE;
  renderAll();
});
document.getElementById('sort-select').addEventListener('change', (e) => {
  appState.sortBy = e.target.value;
  appState.visibleCount = PAGE_SIZE;
  renderListings();
});

// Add / Edit Watch Item form submit
document.getElementById('form-watch').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('watch-id').value;
  const payload = {
    name: document.getElementById('watch-name').value.trim(),
    searchType: document.getElementById('watch-search-type').value,
    maxPrice: document.getElementById('watch-max-price').value,
    minPrice: document.getElementById('watch-min-price').value,
    quantity: Number(document.getElementById('watch-qty').value) || 1,
    keywords: document.getElementById('watch-keywords').value,
    excludeKeywords: document.getElementById('watch-excludes').value,
    notes: document.getElementById('watch-notes').value.trim(),
    optional: document.getElementById('watch-optional').checked,
    crawlNow: document.getElementById('watch-crawl-now').checked,
  };

  try {
    if (id) {
      await api(`/api/watch-items/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      showToast(`Updated "${payload.name}"`);
    } else {
      const res = await api('/api/watch-items', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      appState.selectedWatchId = res.item.id;
      showToast(
        payload.crawlNow
          ? `Added "${payload.name}" — crawling now!`
          : `Added "${payload.name}" to nightly watchlist`
      );
    }
    document.getElementById('modal-watch').close();
    await loadState();
  } catch (err) {
    showToast(err.message);
  }
});

// Import External Listing form submit
document.getElementById('form-import').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    watchItemId: document.getElementById('import-watch-item').value,
    url: document.getElementById('import-url').value.trim(),
    title: document.getElementById('import-title').value.trim(),
    price: document.getElementById('import-price').value,
    sourceName: document.getElementById('import-source').value.trim(),
    location: document.getElementById('import-location').value.trim(),
    description: document.getElementById('import-description').value.trim(),
  };

  try {
    const { listing } = await api('/api/listings/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    document.getElementById('form-import').reset();
    document.getElementById('modal-import').close();
    appState.selectedWatchId = listing.watchItemId;
    appState.activeTab = 'active';
    await loadState();
    showToast(`AI rated "${listing.title}" at ${listing.ai?.score}/100`);
  } catch (err) {
    showToast(err.message);
  }
});

// Settings form submit
document.getElementById('form-settings').addEventListener('submit', async (e) => {
  e.preventDefault();
  const timeVal = document.getElementById('setting-time').value || '02:00';
  const [hh, mm] = timeVal.split(':').map((n) => Number(n));
  const cronExpression = `${Number.isFinite(mm) ? mm : 0} ${Number.isFinite(hh) ? hh : 2} * * *`;

  try {
    await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        suburb: document.getElementById('setting-suburb').value.trim(),
        timezone: document.getElementById('setting-tz').value.trim() || 'Australia/Melbourne',
        cronExpression,
        scheduleEnabled: document.getElementById('setting-schedule-enabled').checked,
        aiProvider: document.getElementById('setting-ai').value,
      }),
    });
    await loadState();
    renderSettingsModal();
    showToast('Settings & nightly schedule updated');
  } catch (err) {
    showToast(err.message);
  }
});

// Add Custom Source submit
document.getElementById('form-add-source').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/sources', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('source-name').value.trim(),
        type: document.getElementById('source-type').value,
        url: document.getElementById('source-url').value.trim(),
      }),
    });
    document.getElementById('form-add-source').reset();
    await loadState();
    renderSettingsModal();
    showToast('Custom source added — click "Crawl Now" to scan it');
  } catch (err) {
    showToast(err.message);
  }
});

// Boot
loadState().catch((err) => {
  console.error(err);
  showToast('Failed to load DealScout state');
});
