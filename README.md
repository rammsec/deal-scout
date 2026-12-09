# DealScout

A local, self-hosted nightly deal crawler and AI-rated shortlist app for secondhand furniture, whitegoods, and any custom item you want to buy next (soundbars, bikes, coffee machines, etc.).

Pre-configured for **Blackburn VIC 3130 (Melbourne East)** with your move-in checklist, and designed so you can add or remove any product crawl in seconds.

## Features

- **Dynamic Watchlist:** Add any item (e.g., *Sound Bar*, *Road Bike*, *Espresso Machine*) with target max price, notes, and auto-generated keywords/exclusions. Crawl starts immediately on add, and you can pause or remove any product crawl anytime.
- **Nightly Scheduler:** Runs automatically once every night (`2:00 AM Australia/Melbourne` by default via `node-cron`), configurable from the UI, plus a standalone `npm run crawl` CLI command for OS cron / macOS `launchd` / Windows Task Scheduler.
- **Live Melbourne & AU Sources (Bot-Friendly / Public Feeds):**
  - **IK2 Mitcham** (5 min from Blackburn — secondhand beds, fridges, front-load washers, dryers, sofas, desks, chairs, TV units, 6-month warranty & flat-rate delivery)
  - **Bargain Home Appliances** (Braeside VIC — factory seconds & brand-new appliances)
  - **Lucky White Goods** (Melbourne — refurbished & factory-second whitegoods)
  - **NAVA Electronics** (Brunswick/Coburg VIC — appliances, TVs, audio/soundbars, vacuums)
  - **Big Mama Appliance Outlet** (Melbourne — factory direct appliances)
  - **OzBargain AU RSS** (deals across electronics, home & garden, sports/bikes — great for any future item)
  - **Custom Sources:** Add any Shopify store or RSS/Atom feed directly in the UI.
- **Facebook Marketplace & Gumtree Workflow:** Because Facebook Marketplace (login wall) and Gumtree (anti-bot `403`) block automated scrapers, DealScout gives you **1-click pre-filtered search links** for every watched item plus a **"+ Paste External Listing"** modal so you can paste any FB/Gumtree post and have the AI rate and track it right inside the same shortlist.
- **AI Deal Rating (0–100):**
  - Works out of the box with a **free built-in smart scorer** (evaluates price vs. budget, RRP discount, price drops between nightly runs, brand reliability, condition/warranty, proximity to Blackburn, and Euro-laundry heat-pump/condenser suitability).
  - Optionally upgrade to **Google Gemini**, **OpenAI**, or **local Ollama** by setting your key in `.env`.
- **Clean Shortlist UI:** Filter by watched item, status (**All Active**, **Top Picks 75+**, **Interested**, **Hidden**), source, or keyword; save personal notes on interested items; hide/restore listings; and jump straight to the original post.

## Quickstart

```bash
git clone https://github.com/rammsec/deal-scout.git
cd deal-scout
npm install
cp .env.example .env
npm start
```

Open **http://127.0.0.1:3456** in your browser and click **Crawl Now** to pull live listings immediately.

## Optional: Enable Cloud or Local LLM Scoring

Edit `.env` (never commit `.env`):

```env
# Option A: Google Gemini
AI_PROVIDER=gemini
GEMINI_API_KEY=your-key-here

# Option B: OpenAI
AI_PROVIDER=openai
OPENAI_API_KEY=your-key-here

# Option C: Local Ollama (100% private & free)
AI_PROVIDER=ollama
OLLAMA_URL=http://127.0.0.1:11434
OLLAMA_MODEL=llama3.2
```

Then restart `npm start` (or switch providers live in **Sources & Schedule**).

## Running Nightly Crawls Without Keeping the Server Open

If you prefer your OS to run the crawl at 2:00 AM even when the web UI isn't running, schedule:

```bash
npm run crawl
```

All discovered listings and scores are saved to `data/deal-scout.json` and appear automatically next time you open the UI.

## Tests

```bash
npm test
```
