import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import { runReadinessTick } from '../src/routes/extras.ts';
import { buildReminders } from '../src/reminders.ts';
import { userSettingsInput } from '../src/schemas.ts';
import { loadCruises, loadItems } from '../src/model.ts';
import { shipOffsetText, shipTime, toInstant } from '../src/timeline.ts';
import type { PushMessage, PushSender } from '../src/push.ts';

describe('extras', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  let flightId = '';
  let hotelId = '';
  let transferId = '';
  let dayId = '';
  const sent: PushMessage[] = [];
  const sender: PushSender = { publicKey: 'K', async send(_t, m) { sent.push(m); return { ok: true }; } };

  before(async () => {
    ctx = await setup({ pushSender: sender });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' });
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Mittelmeer <2027>', kind: 'cruise' })).body.trip.id;
    const cruise = (await ctx.call('POST', `/api/trips/${tripId}/cruises`, admin, {
      shipName: 'MS Aurora', cabin: '12076', bookingRef: 'AUR-99', cost: 3200, currency: 'EUR', paymentStatus: 'deposit', paidAmount: 500, dueDate: '2027-03-01',
      infos: [{ label: 'Notfall Reederei', value: '+49 40 123', kind: 'emergency', source: 'document' }],
      days: [
        { date: '2027-05-10', kind: 'embarkation', portName: 'Genua', country: 'Italien', timezone: 'Europe/Rome', arrival: '12:00', allAboard: '16:30' },
        { date: '2027-05-11', kind: 'port', portName: 'Neapel', country: 'Italien', timezone: 'Europe/Rome', arrival: '08:00', departure: '18:00', allAboard: '17:30' },
        { date: '2027-05-12', kind: 'sea' },
        { date: '2027-05-13', kind: 'port', portName: 'Valletta', country: 'Malta', timezone: 'Europe/Malta' },
        { date: '2027-05-14', kind: 'disembarkation', portName: 'Genua', timezone: 'Europe/Rome', departure: '09:00' },
      ],
    })).body;
    dayId = cruise.days[1].id;
    flightId = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'flight', title: 'Zürich → Genua', startLocal: '2027-05-10T07:00', startTz: 'Europe/Zurich', endLocal: '2027-05-10T08:10', endTz: 'Europe/Rome', confirmation: 'K7XQ2P', details: { gate: 'B12', seat: '12A' } })).body.id;
    hotelId = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'hotel', title: 'Hotel Bristol', startLocal: '2027-05-09T15:00', endLocal: '2027-05-10T10:00', location: 'Via XX Settembre 35, Genua', cost: 180, currency: 'EUR' })).body.id;
    transferId = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'transfer', title: 'Shuttle Hafen', startLocal: '2027-05-10T10:30' })).body.id;
    await ctx.call('POST', '/api/users', admin, { username: 'gast', displayName: 'Gast', password: 'gastpass1' });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  test('ship time: stored on the day, hint in the check, reminder and texts name both times', async () => {
    assert.equal(shipTime('17:30', 60), '18:30');
    assert.equal(shipTime('00:15', -30), '23:45');
    assert.equal(shipOffsetText(60), 'Bordzeit +1 h');
    assert.equal(shipOffsetText(-90), 'Bordzeit −1 h 30 min');
    assert.equal((await ctx.call('PATCH', `/api/cruise-days/${dayId}`, admin, { shipOffset: 25 })).status, 400, 'nur 15-Minuten-Schritte');
    const r = await ctx.call('PATCH', `/api/cruise-days/${dayId}`, admin, { shipOffset: 60 });
    assert.equal(r.body.shipOffset, 60);
    const tl = (await ctx.call('GET', `/api/trips/${tripId}/timeline`, admin)).body;
    const hint = tl.warnings.find((w: any) => w.code === 'ship_time');
    assert.match(hint.message, /Neapel: Bordzeit weicht ab \(Bordzeit \+1 h\)\. Alle an Bord 17:30 Ortszeit = 18:30 Bordzeit\./);
    const settings = userSettingsInput.parse({ notifications: { enabled: true } });
    const rem = buildReminders({ tripId, cruises: loadCruises(db as any, tripId), items: [], defaultTz: 'Europe/Zurich', settings }).find((x) => x.key.startsWith(`board:${dayId}`))!;
    assert.match(rem.body, /Alle an Bord um 17:30 \(Ortszeit, 18:30 Bordzeit\)/);
  });

  test('cost interview: missing prices, currency, payment and due date in date order; "included" is not asked again', async () => {
    assert.equal((await ctx.call('GET', `/api/trips/${tripId}/costs/interview`, anna)).status, 404);
    const q = (await ctx.call('GET', `/api/trips/${tripId}/costs/interview`, admin)).body.questions;
    assert.deepEqual(q.map((x: any) => [x.title, x.missing]), [
      ['Hotel Bristol', ['paymentStatus']],
      ['Zürich → Genua', ['cost', 'currency', 'paymentStatus']],
      ['Shuttle Hafen', ['cost', 'currency', 'paymentStatus']],
    ]);
    await ctx.call('PATCH', `/api/items/${transferId}`, admin, { details: { costIncluded: true } });
    const q2 = (await ctx.call('GET', `/api/trips/${tripId}/costs/interview`, admin)).body.questions;
    assert.ok(!q2.some((x: any) => x.id === transferId));
    const costs = (await ctx.call('GET', `/api/trips/${tripId}/costs`, admin)).body;
    assert.ok(!costs.missingPrice.some((m: any) => m.entryIds.includes(transferId)), 'auch nicht unter „Ohne Preis“');
    await ctx.call('PATCH', `/api/items/${flightId}`, admin, { details: { costNone: true } });
    const q3 = (await ctx.call('GET', `/api/trips/${tripId}/costs/interview`, admin)).body.questions;
    assert.ok(!q3.some((x: any) => x.id === flightId), 'keine Kosten / nicht stattgefunden');
    assert.ok(!(await ctx.call('GET', `/api/trips/${tripId}/costs`, admin)).body.missingPrice.some((m: any) => m.entryIds.includes(flightId)));
    await ctx.call('PATCH', `/api/items/${flightId}`, admin, { details: { gate: 'B12', seat: '12A' } });
  });

  test('ready for the trip: open points by level, with where to go', async () => {
    const r = (await ctx.call('GET', `/api/trips/${tripId}/readiness`, admin)).body;
    const codes = r.points.map((p: any) => p.code);
    assert.ok(codes.includes('costs_missing'));
    assert.ok(codes.includes('flight_number'), 'Flug ohne Flugnummer');
    assert.ok(codes.includes('all_aboard'), 'Valletta ohne Alle an Bord');
    assert.equal(r.start, '2027-05-09');
    const levels = r.points.map((p: any) => p.level);
    assert.deepEqual(levels, [...levels].sort((a: string, b: string) => ({ error: 0, warning: 1, info: 2 } as any)[a] - ({ error: 0, warning: 1, info: 2 } as any)[b]));
  });

  test('notification 7 days before at 09:00, once, only with open warnings', async () => {
    await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { enabled: true } });
    await ctx.call('POST', '/api/push/subscribe', admin, { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
    const fire = toInstant('2027-05-02T09:00', 'Europe/Zurich');
    const tick = (now: number) => runReadinessTick({ db: db as any, defaultTz: 'Europe/Zurich', senders: { sender, apns: null }, aiReview: false }, now);
    assert.equal(await tick(fire - 60_000), 0, 'zu früh');
    assert.equal(await tick(fire + 60_000), 1);
    assert.match(sent.at(-1)!.title, /Mittelmeer <2027>: in einer Woche geht es los/);
    assert.match(sent.at(-1)!.body, /Hafentag ohne „Alle an Bord“/);
    assert.equal(await tick(fire + 120_000), 0, 'nur einmal');
  });

  test('search over all my trips, not over others', async () => {
    const h = (await ctx.call('GET', '/api/search?q=k7xq', admin)).body.hits;
    assert.deepEqual(h.map((x: any) => [x.kind, x.title]), [['item', 'Zürich → Genua']]);
    assert.match(h[0].snippet, /K7XQ2P/);
    assert.ok((await ctx.call('GET', '/api/search?q=12076', admin)).body.hits.some((x: any) => x.kind === 'cruise'));
    assert.ok((await ctx.call('GET', '/api/search?q=valletta', admin)).body.hits.some((x: any) => x.kind === 'day'));
    assert.deepEqual((await ctx.call('GET', '/api/search?q=k7xq', anna)).body.hits, [], 'Anna ist nicht Mitglied');
    assert.deepEqual((await ctx.call('GET', '/api/search?q=%25', admin)).body.hits, [], 'zu kurz');
  });

  test('copy as template: dates moved, bookings and places left behind, copier is owner', async () => {
    const r = await ctx.call('POST', `/api/trips/${tripId}/copy`, admin, { title: 'Mittelmeer 2028', startDate: '2028-05-08' });
    assert.equal(r.status, 201);
    const d = (await ctx.call('GET', `/api/trips/${r.body.tripId}`, admin)).body;
    const f = d.items.find((i: any) => i.type === 'flight');
    assert.equal(f.startLocal, '2028-05-09T07:00', 'um 365 Tage verschoben (Start 09.05. → 08.05.)');
    assert.equal(f.confirmation, null);
    assert.equal(f.details.gate, undefined);
    assert.equal(f.details.seat, undefined);
    assert.equal(d.items.find((i: any) => i.type === 'hotel').cost, null);
    assert.equal(d.cruises[0].days[1].date, '2028-05-10');
    assert.equal(d.cruises[0].days[1].shipOffset, 60);
    assert.equal(d.cruises[0].cabin, null);
    assert.equal(d.cruises[0].cost, null);
    assert.deepEqual(d.members.map((m: any) => m.role), ['owner']);
  });

  test('statistics and emergency page', async () => {
    const s = (await ctx.call('GET', '/api/stats', admin)).body;
    assert.equal(s.trips, 2);
    assert.equal(s.seaDays, 2);
    assert.deepEqual(s.countries, ['Italien', 'Malta']);
    assert.equal(s.topPorts[0].name, 'Genua');
    const e = (await ctx.call('GET', `/api/trips/${tripId}/emergency`, anna)).status;
    assert.equal(e, 404, 'nur Mitglieder');
    const em = (await ctx.call('GET', `/api/trips/${tripId}/emergency`, admin)).body;
    assert.equal(em.ships[0].cabin, '12076');
    assert.equal(em.sections[0].infos[0].kind, 'emergency');
    assert.deepEqual(em.bookings.map((b: any) => b.confirmation), ['K7XQ2P']);
  });

  test('printable review: complete HTML, text escaped', async () => {
    const r = await ctx.call('GET', `/api/trips/${tripId}/report`, admin);
    assert.equal(r.status, 200);
    assert.match(r.raw.headers['content-type'] as string, /text\/html/);
    const html = r.raw.body;
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.ok(html.includes('Mittelmeer &lt;2027&gt;'));
    assert.ok(!html.includes('<2027>'));
    assert.ok(html.includes('Valletta'));
    assert.ok(html.includes('18:30 Bordzeit'));
    assert.ok(html.includes('EUR'));
  });
});
