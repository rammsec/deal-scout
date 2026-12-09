import test from 'node:test';
import assert from 'node:assert/strict';
import { inferWatchDefaults, matchListingToWatchItem } from '../src/matching.js';
import { scoreListingLocal } from '../src/scorer.js';
import { buildPrioritizedQueries, checkBrightDataGuardrails } from '../src/crawlers/brightdata-fb.js';

test('inferWatchDefaults auto-generates synonyms and exclusions for Sound Bar and Road Bike', () => {
  const sb = inferWatchDefaults('Sound Bar');
  assert.ok(sb.keywords.includes('soundbar'));
  assert.ok(sb.keywords.includes('sound bar'));
  assert.ok(sb.excludeKeywords.includes('wall mount'));

  const bike = inferWatchDefaults('Road Bike');
  assert.ok(bike.keywords.includes('bicycle'));
  assert.ok(bike.excludeKeywords.includes('bike rack'));
});

test('matchListingToWatchItem matches real items and rejects accessories', () => {
  const fridgeWatch = {
    id: 'w1',
    name: '2-Door Fridge',
    active: true,
    keywords: ['fridge', 'refrigerator'],
    excludeKeywords: ['bar fridge', 'mini fridge', 'magnet', 'filter'],
    minPrice: 120,
    maxPrice: 800,
  };

  assert.equal(
    matchListingToWatchItem({ title: 'Westinghouse 420L Bottom Mount Fridge', price: 450 }, fridgeWatch).matched,
    true
  );
  assert.equal(
    matchListingToWatchItem({ title: 'Husky 90L Mini Fridge', price: 180 }, fridgeWatch).matched,
    false
  );
  assert.equal(
    matchListingToWatchItem({ title: 'LG Fridge Water Filter Replacement', price: 35 }, fridgeWatch).matched,
    false
  );
});

test('scoreListingLocal rewards Euro heat-pump dryers and penalizes vented dryers', () => {
  const dryerWatch = {
    name: 'Front Load Dryer (Euro)',
    maxPrice: 800,
    notes: 'Electric Euro laundry — prefer heat pump or condenser dryer',
  };
  const settings = { suburb: 'Blackburn VIC 3130' };

  const heatPump = scoreListingLocal(
    {
      sourceId: 'ik2-mitcham',
      title: 'Bosch Serie 6 8kg Heat Pump Dryer',
      description: 'Very good condition with 6-month warranty',
      price: 520,
      location: 'Mitcham VIC',
    },
    dryerWatch,
    settings
  );

  const vented = scoreListingLocal(
    {
      sourceId: 'other',
      title: 'Cheap 5kg Vented Clothes Dryer',
      description: 'Fair condition, scratched side',
      price: 450,
      location: 'Geelong VIC',
    },
    dryerWatch,
    settings
  );

  assert.ok(heatPump.score >= 80, `Expected heat pump >= 80, got ${heatPump.score}`);
  assert.ok(heatPump.score > vented.score + 25, `Expected heat pump (${heatPump.score}) >> vented (${vented.score})`);
});

test('keyword search expands move out / moving sale variants including common typos', () => {
  const kw = inferWatchDefaults('Move Out Sale');
  assert.ok(kw.keywords.includes('moving sale'));
  assert.ok(kw.keywords.includes('moveing sale'));
  assert.ok(kw.keywords.includes('house clearance'));

  const saleWatch = {
    id: 'w-sale',
    name: 'Move Out Sale',
    searchType: 'keyword',
    active: true,
    keywords: kw.keywords,
    excludeKeywords: ['moving box', 'removalist'],
    minPrice: 0,
    maxPrice: 2500,
  };

  assert.equal(
    matchListingToWatchItem(
      { title: 'Fridge + Washer Bundle', description: 'Urgent moveing sale everything must go by Sunday', price: 650 },
      saleWatch
    ).matched,
    true
  );
  assert.equal(
    matchListingToWatchItem(
      { title: 'Used Moving Box Pack of 20', description: 'Cardboard boxes', price: 20 },
      saleWatch
    ).matched,
    false
  );
});

test('Bright Data guardrails enforce monthly safety cap and 20h cooldown', () => {
  const cfg = { configured: true, monthlyBudget: 2500, minHoursBetweenRuns: 20 };

  // Allowed on first run
  assert.equal(checkBrightDataGuardrails({ records: 0, lastRunAt: null }, cfg).allowed, true);

  // Blocked if run 5 hours ago (within 20h cooldown)
  const fiveHrsAgo = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
  const cd = checkBrightDataGuardrails({ records: 32, lastRunAt: fiveHrsAgo }, cfg);
  assert.equal(cd.allowed, false);
  assert.match(cd.reason, /Cooldown active/);

  // Blocked if monthly safety cap reached
  const cap = checkBrightDataGuardrails({ records: 2500, lastRunAt: null }, cfg);
  assert.equal(cap.allowed, false);
  assert.match(cap.reason, /Monthly safety cap reached/);

  // Query prioritizer restricts to keyword watch items only by default (skipping products)
  const queries = buildPrioritizedQueries(
    [
      { name: 'TV', active: true, optional: true },
      { name: '2-Door Fridge', active: true, optional: false },
      { name: 'Move-Out Sales', active: true, searchType: 'keyword', keywords: ['move out sale', 'moving sale', 'house clearance'] },
    ],
    'Melbourne, Australia',
    { maxQueries: 8 }
  );
  assert.deepEqual(
    queries.map((q) => q.keyword),
    ['move out sale', 'moving sale', 'house clearance']
  );
  assert.equal(queries[0].city, 'Melbourne, Australia');
});


