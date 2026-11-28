import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import type { Extractor } from '../src/ai/types.ts';
import { addressCandidates, describeCode, placesByDate, tripWeather } from '../src/weather.ts';
import { anthropicUsage, costOf, priceFor, recordUsage } from '../src/ai/usage.ts';
import type { ApnsSender } from '../src/apns.ts';
import type { PushMessage } from '../src/push.ts';

describe('packing list', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  let anna = '';
  let annaId = '';
  let tripId = '';
  let lastPackingInput: any = null;
  const extractor: Extractor = {
    model: 'fake',
    async extract() { throw new Error('nicht gebraucht'); },
    async check() {},
    async packing(input) {
      lastPackingInput = input;
      return { items: [{ text: 'Reisepass / Ausweis', category: 'Dokumente' }, { text: 'Regenjacke', category: 'Kleidung' }, { text: 'regenjacke', category: 'Kleidung' }] };
    },
  };

  before(async () => {
    ctx = await setup({ extractor });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Mittelmeer', kind: 'cruise', startDate: '2027-05-08', endDate: '2027-05-15' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
  });
  after(async () => ctx.cleanup());

  test('templates add their items once; duplicates are skipped', async () => {
    const r1 = await ctx.call('POST', `/api/trips/${tripId}/packing/template`, admin, { template: 'basis' });
    assert.ok(r1.body.added > 10);
    const r2 = await ctx.call('POST', `/api/trips/${tripId}/packing/template`, admin, { template: 'basis' });
    assert.equal(r2.body.added, 0);
    await ctx.call('POST', `/api/trips/${tripId}/packing/template`, admin, { template: 'cruise' });
    const list = (await ctx.call('GET', `/api/trips/${tripId}/packing`, anna)).body;
    assert.ok(list.items.some((i: any) => i.text.startsWith('Abendgarderobe') && i.category === 'Kleidung'));
    assert.equal(list.suggest, true);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/packing/template`, admin, { template: 'gibtsnicht' })).status, 400);
  });

  test('a viewer may tick off, but not add or rename', async () => {
    const item = (await ctx.call('GET', `/api/trips/${tripId}/packing`, anna)).body.items[0];
    const ticked = await ctx.call('PATCH', `/api/packing/${item.id}`, anna, { checked: true });
    assert.equal(ticked.status, 200);
    assert.deepEqual([ticked.body.checked, ticked.body.checkedBy], [true, annaId]);
    assert.equal((await ctx.call('PATCH', `/api/packing/${item.id}`, anna, { text: 'anders' })).status, 403);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/packing`, anna, { text: 'Kamera' })).status, 403);
  });

  test('own items with person; same text twice is refused; reset clears all ticks', async () => {
    const r = await ctx.call('POST', `/api/trips/${tripId}/packing`, admin, { text: 'Kamera', category: 'Technik', assignee: annaId });
    assert.equal(r.status, 201);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/packing`, admin, { text: 'kamera', category: 'Technik', assignee: annaId })).status, 409);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/packing`, admin, { text: 'Fernglas', assignee: 'fremd' })).status, 400);
    await ctx.call('POST', `/api/trips/${tripId}/packing/reset`, admin);
    assert.ok((await ctx.call('GET', `/api/trips/${tripId}/packing`, admin)).body.items.every((i: any) => !i.checked));
  });

  test('AI suggestions leave out what is already on the list and duplicates; nothing is saved', async () => {
    const before = (await ctx.call('GET', `/api/trips/${tripId}/packing`, admin)).body.items.length;
    const r = await ctx.call('POST', `/api/trips/${tripId}/packing/suggest`, admin);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.suggestions, [{ text: 'Regenjacke', category: 'Kleidung' }]);
    assert.equal(lastPackingInput.kind, 'cruise');
    assert.ok(lastPackingInput.existing.includes('Reisepass / Ausweis'));
    assert.equal((await ctx.call('GET', `/api/trips/${tripId}/packing`, admin)).body.items.length, before);
    const add = await ctx.call('POST', `/api/trips/${tripId}/packing/bulk`, admin, { items: r.body.suggestions });
    assert.equal(add.body.added, 1);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/packing/suggest`, anna)).status, 403);
  });
});

describe('weather', () => {
  test('codes and address parts', () => {
    assert.deepEqual(describeCode(0), { icon: '☀️', text: 'sonnig' });
    assert.equal(describeCode(63).text, 'Regen');
    assert.equal(describeCode(95).icon, '⛈️');
    assert.deepEqual(addressCandidates('Via Nazionale 22, 00184 Rom, Italien'), ['Rom', 'Italien']);
  });

  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let tripId = '';
  const requests: string[] = [];
  const weatherFetch = (async (url: string | URL) => {
    const u = String(url);
    requests.push(u);
    if (u.includes('geocoding-api')) {
      const name = new URL(u).searchParams.get('name');
      const coords: Record<string, [number, number]> = { Rom: [41.9, 12.5], Neapel: [40.85, 14.27] };
      const c = coords[name ?? ''];
      return new Response(JSON.stringify({ results: c ? [{ latitude: c[0], longitude: c[1], feature_code: 'PPLC' }] : [{ latitude: 1, longitude: 1, feature_code: 'PCLI' }] }));
    }
    const lat = new URL(u).searchParams.get('latitude');
    const time = ['2027-05-09', '2027-05-10', '2027-05-11', '2027-05-12'];
    return new Response(JSON.stringify({ daily: { time, weather_code: time.map(() => (lat === '41.9' ? 0 : 61)), temperature_2m_max: [24, 25, 26, 27], temperature_2m_min: [15, 15, 16, 16], precipitation_probability_max: [10, 0, 80, 20], wind_speed_10m_max: [12, 10, 30, 8] } }));
  }) as typeof fetch;

  before(async () => {
    ctx = await setup({ weatherFetch });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom', startDate: '2027-05-09', endDate: '2027-05-12' })).body.trip.id;
    await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'hotel', title: 'Hotel Artemide', startLocal: '2027-05-09T14:00', startTz: 'Europe/Rome', endLocal: '2027-05-11T10:00', location: 'Via Nazionale 22, 00184 Rom, Italien' });
    await ctx.call('POST', `/api/trips/${tripId}/cruises`, admin, { shipName: 'MS Aurora', days: [{ date: '2027-05-11', kind: 'port', portName: 'Neapel', timezone: 'Europe/Rome' }] });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  test('a place per day: hotel city, then the port; later days keep the last place', () => {
    assert.deepEqual(placesByDate(db as any, tripId).map((p) => [p.date, p.label]), [['2027-05-09', 'Rom'], ['2027-05-10', 'Rom'], ['2027-05-11', 'Neapel'], ['2027-05-12', 'Neapel']]);
  });

  test('forecast per day, only within 16 days; geocoding and forecast are cached', async () => {
    const now = Date.parse('2027-05-08T08:00:00Z');
    const days = await tripWeather(db as any, tripId, weatherFetch, now);
    assert.deepEqual(days[0], { date: '2027-05-09', place: 'Rom', icon: '☀️', text: 'sonnig', tMax: 24, tMin: 15, rain: 10, wind: 12 });
    assert.equal(days[2]!.place, 'Neapel');
    assert.equal(days[2]!.text, 'Regen');
    const n = requests.length;
    await tripWeather(db as any, tripId, weatherFetch, now + 60_000);
    assert.equal(requests.length, n, 'zweiter Abruf aus dem Zwischenspeicher');
    assert.deepEqual(await tripWeather(db as any, tripId, weatherFetch, Date.parse('2027-04-01T08:00:00Z')), [], 'zu weit voraus');
  });

  test('countries are not taken as places', async () => {
    const t = (await ctx.call('POST', '/api/trips', admin, { title: 'X', startDate: '2027-05-09', endDate: '2027-05-09' })).body.trip.id;
    await ctx.call('POST', `/api/trips/${t}/items`, admin, { type: 'stop', title: 'Italien', startLocal: '2027-05-09', endLocal: '2027-05-09' });
    assert.deepEqual(await tripWeather(db as any, t, weatherFetch, Date.parse('2027-05-08T08:00:00Z')), []);
  });

  test('API', async () => {
    const r = await ctx.call('GET', `/api/trips/${tripId}/weather`, admin);
    assert.equal(r.status, 200);
    assert.equal(r.body.source, 'Open-Meteo');
  });
});

describe('AI usage and cost', () => {
  test('Claude prices are built in; others need the admin; usage of the Claude API counts cache tokens as input', () => {
    assert.deepEqual(priceFor('anthropic', 'claude-opus-5-5', {}), { input: 4, output: 20, search: 10 });
    assert.equal(priceFor('openai', 'gpt-5', {}), null);
    assert.deepEqual(priceFor('openai', 'gpt-5', { openai: { input: 1.25, output: 10 } }), { input: 1.25, output: 10, search: 0 });
    assert.equal(costOf({ input: 1_000_000, output: 100_000, searches: 10 }, { input: 4, output: 20, search: 10 }), 6.1);
    assert.deepEqual(anthropicUsage({ input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3, server_tool_use: { web_search_requests: 2 } }), { input: 15, output: 3, searches: 2 });
  });

  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  const sent: PushMessage[] = [];
  const apns: ApnsSender = { async send(_t, m) { sent.push(m); return { ok: true }; } };
  before(async () => {
    ctx = await setup({ apnsSender: apns });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/push/apns', admin, { token: 'ef'.repeat(32), deviceName: 'iPhone-App' });
  });
  after(async () => ctx.cleanup());

  test('usage is summed per month and model, with estimated cost; unknown prices are named', async () => {
    recordUsage('anthropic', 'claude-opus-5-5', { input: 500_000, output: 50_000, searches: 0 });
    recordUsage('anthropic', 'claude-opus-5-5', { input: 500_000, output: 50_000, searches: 10 });
    recordUsage('openai', 'gpt-5', { input: 1000, output: 1000 });
    const u = (await ctx.call('GET', '/api/ai/usage', admin)).body;
    const claude = u.current.rows.find((r: any) => r.provider === 'anthropic');
    assert.deepEqual([claude.calls, claude.input, claude.output, claude.searches, claude.cost, claude.label], [2, 1_000_000, 100_000, 10, 6.1, 'Claude']);
    assert.equal(u.current.rows.find((r: any) => r.provider === 'openai').cost, null);
    assert.equal(u.current.complete, false);
    assert.equal(u.current.total, 6.1);
  });

  test('budget: admins get one message at 80 % and one at 100 %', async () => {
    await ctx.call('PUT', '/api/ai/usage/settings', admin, { monthlyBudget: 7, prices: { openai: { input: 1, output: 1 } } });
    recordUsage('anthropic', 'claude-opus-5-5', { input: 1, output: 1 });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sent.map((m) => m.title), ['💸 KI-Budget zu 80 % verbraucht']);
    recordUsage('anthropic', 'claude-opus-5-5', { input: 1, output: 1 });
    recordUsage('anthropic', 'claude-opus-5-5', { input: 250_000, output: 0 });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(sent.map((m) => m.title), ['💸 KI-Budget zu 80 % verbraucht', '💸 KI-Budget erreicht']);
    recordUsage('anthropic', 'claude-opus-5-5', { input: 250_000, output: 0 });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sent.length, 2, 'nur einmal je Stufe');
  });
});
