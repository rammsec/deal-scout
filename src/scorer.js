/**
 * Hybrid AI Listing Scorer:
 * - Default ('local'): Fast, transparent, zero-cost heuristic AI scorer tuned for Melbourne/AU secondhand & clearance buying.
 * - Optional ('gemini' | 'openai' | 'ollama'): Sends listing + watch item context to an LLM for deep spec/condition analysis.
 */

const REPUTABLE_BRANDS = [
  'bosch', 'miele', 'fisher & paykel', 'fisher and paykel', 'electrolux', 'lg', 'samsung',
  'westinghouse', 'mitsubishi', 'panasonic', 'sharp', 'breville', 'delonghi', 'noirot',
  'dyson', 'shark', 'roborock', 'sony', 'sonos', 'bose', 'jbl', 'sennheiser', 'hisense', 'tcl',
  'herman miller', 'steelcase', 'haworth', 'secretlab', 'ikea', 'koala', 'sealy', 'sleepmaker',
  'king living', 'freedom', 'nick scali', 'trek', 'giant', 'specialized', 'cannondale', 'merida', 'shimano',
];

const BUDGET_BRANDS = ['kogan', 'anko', 'kmart', 'esatto', 'devanti', 'artiss', 'chiq', 'midea', 'haier'];

const RED_FLAGS = [
  { rx: /\b(parts only|not working|broken|faulty|needs repair|spares|untested)\b/i, penalty: 35, reason: 'Listing mentions fault / repair needed' },
  { rx: /\b(stained|heavily scratched|cracked screen|leaking|rust|mould|mold)\b/i, penalty: 20, reason: 'Visible wear or damage noted' },
  { rx: /\b(top load|top loader)\b/i, penalty: 0, reason: '' }, // handled contextually
];

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function tierForScore(score) {
  if (score >= 80) return 'great';
  if (score >= 65) return 'good';
  if (score >= 48) return 'fair';
  return 'pass';
}

export function scoreListingLocal(listing, watchItem, settings, { priceDropped = false, previousPrice = null } = {}) {
  let score = 46;
  const pros = [];
  const cons = [];

  const text = `${listing.title || ''} ${listing.description || ''} ${listing.condition || ''} ${(listing.tags || []).join(' ')}`.toLowerCase();

  // 1. Price vs Max Budget
  if (typeof listing.price === 'number' && listing.price > 0) {
    if (typeof watchItem.maxPrice === 'number' && watchItem.maxPrice > 0) {
      const ratio = listing.price / watchItem.maxPrice;
      if (ratio <= 0.45) {
        score += 20;
        pros.push(`Well under your $${watchItem.maxPrice} budget ($${listing.price})`);
      } else if (ratio <= 0.65) {
        score += 15;
        pros.push(`Well under your $${watchItem.maxPrice} budget ($${listing.price})`);
      } else if (ratio <= 0.85) {
        score += 10;
        pros.push(`Comfortably under $${watchItem.maxPrice} target ($${listing.price})`);
      } else if (ratio <= 1.0) {
        score += 5;
        pros.push(`Within your $${watchItem.maxPrice} budget`);
      } else if (ratio <= 1.2) {
        score -= 8;
        cons.push(`Slightly over $${watchItem.maxPrice} target ($${listing.price})`);
      } else {
        score -= 20;
        cons.push(`Significantly over $${watchItem.maxPrice} target ($${listing.price})`);
      }
    } else {
      pros.push(`Listed at $${listing.price} AUD`);
    }

    // RRP / compare-at savings
    if (typeof listing.compareAtPrice === 'number' && listing.compareAtPrice > listing.price) {
      const pct = Math.round(((listing.compareAtPrice - listing.price) / listing.compareAtPrice) * 100);
      if (pct >= 40) {
        score += 10;
        pros.push(`${pct}% off RRP ($${listing.compareAtPrice})`);
      } else if (pct >= 20) {
        score += 6;
        pros.push(`${pct}% off RRP ($${listing.compareAtPrice})`);
      }
    }
  } else {
    score -= 6;
    cons.push('Price not clearly listed — verify on post');
  }

  // 2. Price drop since previous nightly crawl
  if (priceDropped && previousPrice) {
    score += 9;
    pros.push(`Price dropped from $${previousPrice} to $${listing.price}`);
  }

  // 3. Condition & warranty
  if (/\b(brand new|as new|like new|sealed|unopened)\b/i.test(text)) {
    score += 8;
    pros.push('Like-new / brand-new condition');
  } else if (/\b(very good|excellent|mint)\b/i.test(text)) {
    score += 6;
    pros.push('Very good condition');
  } else if (/\b(factory second|refurbished|carton damaged)\b/i.test(text)) {
    score += 4;
    pros.push('Factory second / refurbished value');
  } else if (/\b(fair condition)\b/i.test(text)) {
    score -= 6;
    cons.push('Fair condition — inspect cosmetic wear');
  }

  if (/\b(warranty|6-month|12 month|12-month|manufacturer warranty)\b/i.test(text) || listing.sourceId === 'ik2-mitcham') {
    score += 5;
    pros.push('Includes dealer/manufacturer warranty');
  }

  // 4. Brand recognition
  const matchedReputable = REPUTABLE_BRANDS.find((b) => text.includes(b));
  const matchedBudget = BUDGET_BRANDS.find((b) => text.includes(b));
  if (matchedReputable) {
    score += 7;
    pros.push(`Reputable brand (${matchedReputable.replace(/\b\w/g, (c) => c.toUpperCase())})`);
  } else if (matchedBudget) {
    score -= 4;
    cons.push(`Budget-tier brand (${matchedBudget.toUpperCase()})`);
  }

  // 5. Location & delivery convenience (tailored to Blackburn VIC or user suburb)
  const suburbLower = String(settings?.suburb || 'blackburn').toLowerCase();
  const locText = `${listing.location || ''} ${listing.deliveryNote || ''}`.toLowerCase();
  if (listing.sourceId === 'ik2-mitcham' || locText.includes('mitcham') || locText.includes('blackburn') || locText.includes('box hill') || locText.includes('nunawading') || locText.includes('heathmont')) {
    score += 7;
    pros.push('Right next to Blackburn — easy local delivery/inspection');
  } else if (locText.includes('flat-rate') || locText.includes('free delivery') || locText.includes('melbourne delivery')) {
    score += 4;
    pros.push('Melbourne delivery available');
  } else if (suburbLower && locText.includes(suburbLower.split(' ')[0])) {
    score += 6;
    pros.push('Local to your suburb');
  }

  // 6. Contextual smart checks from user notes (e.g., Euro laundry dryer, front load, queen size)
  const watchNotes = `${watchItem.name || ''} ${watchItem.notes || ''}`.toLowerCase();
  if (watchNotes.includes('heat pump') || watchNotes.includes('condenser') || watchNotes.includes('euro')) {
    if (/\b(heat pump|heat-pump)\b/i.test(text)) {
      score += 12;
      pros.push('Heat-pump dryer — ideal for Euro laundry (low power, no vent needed)');
    } else if (/\bcondenser\b/i.test(text)) {
      score += 8;
      pros.push('Condenser dryer — suits Euro laundry without external venting');
    } else if (/\bvented\b/i.test(text)) {
      score -= 18;
      cons.push('Vented dryer — needs external exhaust for Euro laundry');
    }
  }

  if (watchNotes.includes('front load') && /\b(front load|front loader)\b/i.test(text)) {
    score += 5;
    pros.push('Confirmed front-load model');
  }

  if (watchNotes.includes('queen') && /\bqueen\b/i.test(text)) {
    score += 4;
  }

  // Move-out / bundle opportunity bonus
  if (/\b(move out|move-out|moving sale|moveing sale|moving house|moving overseas|relocating|house clearance|everything must go|bundle|combo)\b/i.test(text)) {
    score += 7;
    pros.push('Move-out / bundle listing — strong negotiation or multi-item value');
  }

  // 7. Red flags
  for (const rf of RED_FLAGS) {
    if (rf.penalty > 0 && rf.rx.test(text)) {
      score -= rf.penalty;
      cons.push(rf.reason);
    }
  }

  const finalScore = clamp(score, 5, 98);
  const tier = tierForScore(finalScore);

  const summary =
    tier === 'great'
      ? `Strong match for ${watchItem.name}: ${pros.slice(0, 2).join('; ') || 'good value and condition'}.`
      : tier === 'good'
        ? `Solid option for ${watchItem.name}${pros[0] ? ` — ${pros[0].toLowerCase()}` : ''}.`
        : tier === 'fair'
          ? `Worth a quick look${cons[0] ? `, though note: ${cons[0].toLowerCase()}` : ''}.`
          : `Likely a pass${cons[0] ? ` (${cons[0].toLowerCase()})` : ''}.`;

  return {
    score: finalScore,
    tier,
    summary,
    pros: pros.slice(0, 4),
    cons: cons.slice(0, 3),
    provider: 'local',
    scoredAt: new Date().toISOString(),
  };
}

function buildLlmPrompt(listing, watchItem, settings) {
  return `You are a sharp, practical secondhand & clearance shopping assistant helping a buyer in ${settings.suburb || 'Blackburn VIC 3130, Australia'}.
Rate this listing for the buyer's watched item.

WATCHED ITEM:
- Name: ${watchItem.name}
- Max Budget: ${watchItem.maxPrice ? `$${watchItem.maxPrice} AUD` : 'Flexible'}
- Buyer Notes: ${watchItem.notes || 'None'}

LISTING:
- Title: ${listing.title}
- Price: ${listing.price != null ? `$${listing.price} AUD` : 'Not specified'}
- Original RRP: ${listing.compareAtPrice ? `$${listing.compareAtPrice} AUD` : 'Unknown'}
- Condition: ${listing.condition || 'Unknown'}
- Source / Location: ${listing.sourceName} (${listing.location || 'Melbourne'})
- Delivery: ${listing.deliveryNote || 'Unknown'}
- Description: ${(listing.description || '').slice(0, 700)}

Return ONLY valid JSON with no markdown fences:
{
  "score": <integer 0-100>,
  "summary": "<1 concise sentence explaining value & fit>",
  "pros": ["<short pro 1>", "<short pro 2>"],
  "cons": ["<short con or watchout 1>"]
}`;
}

function parseLlmJson(text) {
  const cleaned = String(text || '')
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON object found in LLM response');
  const parsed = JSON.parse(match[0]);
  const score = clamp(Number(parsed.score) || 50, 0, 100);
  return {
    score,
    tier: tierForScore(score),
    summary: String(parsed.summary || '').trim().slice(0, 220),
    pros: Array.isArray(parsed.pros) ? parsed.pros.map(String).slice(0, 4) : [],
    cons: Array.isArray(parsed.cons) ? parsed.cons.map(String).slice(0, 3) : [],
  };
}

async function scoreWithGemini(prompt, settings) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY not set');
  const model = settings.geminiModel || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const out = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  return { ...parseLlmJson(out), provider: `gemini:${model}`, scoredAt: new Date().toISOString() };
}

async function scoreWithOpenAI(prompt, settings) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OPENAI_API_KEY not set');
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = settings.openaiModel || 'gpt-4o-mini';
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
  const data = await res.json();
  const out = data?.choices?.[0]?.message?.content;
  return { ...parseLlmJson(out), provider: `openai:${model}`, scoredAt: new Date().toISOString() };
}

async function scoreWithOllama(prompt, settings) {
  const baseUrl = (settings.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = settings.ollamaModel || 'llama3.2';
  const res = await fetch(`${baseUrl}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      format: 'json',
      stream: false,
    }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const data = await res.json();
  return { ...parseLlmJson(data?.response), provider: `ollama:${model}`, scoredAt: new Date().toISOString() };
}

export function getAiProviderStatus(settings) {
  return {
    activeProvider: settings.aiProvider || 'local',
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
    ollamaUrl: settings.ollamaUrl || 'http://127.0.0.1:11434',
  };
}

export async function scoreListing(listing, watchItem, settings, meta = {}) {
  const provider = settings?.aiProvider || 'local';
  if (provider === 'local') {
    return scoreListingLocal(listing, watchItem, settings, meta);
  }

  try {
    const prompt = buildLlmPrompt(listing, watchItem, settings);
    if (provider === 'gemini') return await scoreWithGemini(prompt, settings);
    if (provider === 'openai') return await scoreWithOpenAI(prompt, settings);
    if (provider === 'ollama') return await scoreWithOllama(prompt, settings);
  } catch (err) {
    console.warn(`[scorer] ${provider} failed (${err.message}), falling back to local scorer`);
  }

  return scoreListingLocal(listing, watchItem, settings, meta);
}
