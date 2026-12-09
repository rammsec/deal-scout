const USER_AGENT = 'DealScout-Personal/1.0 (+local-watchlist-crawler)';

export async function fetchText(url, { timeoutMs = 12000, accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: accept,
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const text = await fetchText(url, { timeoutMs, accept: 'application/json' });
  return JSON.parse(text);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
