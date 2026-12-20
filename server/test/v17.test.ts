/** 1.7.0: live train status (Deutsche Bahn, SBB), deadlines, passport validity, Home Assistant. */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import { findStation, localAt, parseDbBoard, parseSbbBoard, parseTrainNumber, pickStada, runTrainTick, stationScore, trainNotice } from '../src/trainStatus.ts';
import { addMonths, deadlinesOf, deadlineValue, passportCheck, runDeadlineTick } from '../src/deadlines.ts';
import { haState, webhookHint } from '../src/homeassistant.ts';
import { normalizeExtraction } from '../src/ai/normalize.ts';

/** OpenBoards /departures answer (format after the DB announcement and db-timetable-mcp 3.0). */
const BOARD = (time: string, platform: string, cancelled = false) => ({
  departures: [
    { evaNumber: '8000105', journeyId: 'j-re', timeSchedule: '2027-03-10T14:32:00+01:00', time: '2027-03-10T14:32:00+01:00', timeType: 'SCHEDULE',
      platformSchedule: { name: '2' }, transport: { type: 'REGIONAL_TRAIN', category: 'RE', journeyNumber: 4711, line: { name: 'RE 7' } } },
    { evaNumber: '8000105', journeyId: 'j-ice75', timeSchedule: '2027-03-10T13:32:00Z', time, timeType: 'REAL', cancelled,
      platformSchedule: { name: '7' }, platform: { name: platform }, messages: [11, 12],
      transport: { type: 'HIGH_SPEED_TRAIN', category: 'ICE', journeyNumber: 75 } },
  ],
  messages: { risCauseCodes: [{ messageID: 11, descriptions: [{ language: 'deu', text: 'Reparatur am Zug' }] }],
    attributes: [{ messageID: 12, descriptions: [{ language: 'deu', text: 'Bordrestaurant' }] }] },
  stopPlaces: [{ evaNumber: '8000105', localizedNames: [{ language: 'deu', name: 'Frankfurt(Main)Hbf' }] }],
  meta: { consideredStopPlaces: ['8000105'] },
});

/** StaDa /stations?searchstring=Frankfurt* (format after the StaDa v2 documentation). */
const STADA = [
  { number: 1866, name: 'Frankfurt (Main) Süd', category: 2, evaNumbers: [{ number: 8002041, isMain: true }] },
  { number: 1866, name: 'Frankfurt (Oder)', category: 2, evaNumbers: [{ number: 8010113, isMain: true }] },
  { number: 1866, name: 'Frankfurt (Main) Hbf', category: 1, evaNumbers: [{ number: 8098105, isMain: false }, { number: 8000105, isMain: true }] },
];

describe('train status: parsers', () => {
  test('train numbers, local times', () => {
    assert.deepEqual(parseTrainNumber('ICE 75'), { category: 'ICE', number: '75' });
    assert.deepEqual(parseTrainNumber('ic 008'), { category: 'IC', number: '8' });
    assert.deepEqual(parseTrainNumber('1234'), { category: null, number: '1234' });
    assert.equal(parseTrainNumber('Zug nach Bern'), null);
    assert.equal(localAt('2027-03-10T13:49:00Z', 'Europe/Berlin'), '2027-03-10T14:49');
    assert.equal(localAt('2027-07-10T14:49:00+02:00', 'Europe/Berlin'), '2027-07-10T14:49');
    assert.equal(localAt('2027-03-10T14:49', 'Europe/Berlin'), '2027-03-10T14:49');
    assert.equal(localAt(null, 'Europe/Berlin'), null);
  });

  test('DB OpenBoards: the right departure by number, by line and minute as fallback; delay, platform, reasons', () => {
    const b = BOARD('2027-03-10T13:49:00Z', '9');
    const live = parseDbBoard(b, { category: 'ICE', number: '75' }, '2027-03-10T14:32', 'Europe/Berlin', '8000105')!;
    assert.deepEqual(live, { provider: 'db', station: 'Frankfurt(Main)Hbf', stationId: '8000105', stopId: 'j-ice75', depScheduled: '2027-03-10T14:32',
      depRevised: '2027-03-10T14:49', delayMinutes: 17, cancelled: false, platform: '9', platformPlanned: '7', messages: ['Reparatur am Zug'] });
    assert.equal(parseDbBoard(b, { category: 'RE', number: '7' }, '2027-03-10T14:32', 'Europe/Berlin', '8000105')?.stopId, 'j-re', 'Regionalzug über Linie und Minute');
    assert.equal(parseDbBoard(b, { category: 'ICE', number: '999' }, '2027-03-10T15:00', 'Europe/Berlin', '8000105'), null);
    assert.equal(parseDbBoard(BOARD('2027-03-10T13:32:00Z', '7', true), { category: 'ICE', number: '75' }, '2027-03-10T14:32', 'Europe/Berlin', '8000105')?.cancelled, true);
    assert.equal(parseDbBoard({ departures: [] }, { category: 'ICE', number: '75' }, '2027-03-10T14:32', 'Europe/Berlin', '8000105'), null);
  });

  test('SBB stationboard: by category and number, else by minute; delay and new platform', () => {
    const body = {
      station: { id: '8503000', name: 'Zürich HB' },
      stationboard: [
        { category: 'S', number: '8', stop: { departure: '2027-03-10T14:32:00+0100', delay: 0, platform: '3' } },
        { category: 'IC', number: '8', name: 'IC 8 734', stop: { departure: '2027-03-10T14:32:00+0100', delay: 4, platform: '31', prognosis: { platform: '33', departure: '2027-03-10T14:36:00+0100' } } },
      ],
    };
    const live = parseSbbBoard(body, { category: 'IC', number: '734' }, '2027-03-10T14:32')!;
    assert.equal(live.provider, 'sbb');
    assert.equal(live.delayMinutes, 4);
    assert.equal(live.depRevised, '2027-03-10T14:36');
    assert.equal(live.platform, '33');
    assert.equal(live.platformPlanned, '31');
    assert.equal(parseSbbBoard(body, { category: 'IR', number: '99' }, '2027-03-10T09:00'), null);
  });

  test('station names: Hbf/Hauptbahnhof/HB, umlauts, brackets; StaDa picks the closest and biggest station', () => {
    assert.equal(stationScore('Frankfurt(Main)Hbf', 'Frankfurt (Main) Hbf'), 2);
    assert.equal(stationScore('Frankfurt Hauptbahnhof', 'Frankfurt (Main) Hbf'), 1);
    assert.equal(stationScore('Koeln Hbf', 'Köln Hbf'), 2);
    assert.equal(stationScore('Zürich HB', 'Zürich HB'), 2);
    assert.equal(stationScore('Dortmund Hbf', 'Mund, Dorf'), 0);
    assert.equal(stationScore('Frankfurt Hbf', 'Frankfurt (Oder)'), 0);
    const body = { result: STADA };
    assert.deepEqual(pickStada(body, 'Frankfurt Hbf'), { id: '8000105', name: 'Frankfurt (Main) Hbf' });
    assert.deepEqual(pickStada(body, 'Frankfurt'), { id: '8000105', name: 'Frankfurt (Main) Hbf' }, 'nur die Stadt: größter Bahnhof');
    assert.deepEqual(pickStada(body, 'Frankfurt (Oder)'), { id: '8010113', name: 'Frankfurt (Oder)' });
    assert.equal(pickStada(body, 'Hamburg Hbf'), null);
  });

  test('station lookup: opendata ids count only for Swiss stations, German ones come from StaDa', async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      if (url.includes('opendata')) {
        if (url.includes('Dortmund')) return Response.json({ stations: [{ id: '8505724', name: 'Mund, Dorf' }] });
        if (url.includes('Frankfurt')) return Response.json({ stations: [{ id: '8011068', name: 'Frankfurt(Main)Hbf' }] });
        return Response.json({ stations: [{ id: '8503000', name: 'Zürich HB' }] });
      }
      if (url.includes('Dortmund')) return Response.json({ result: [{ name: 'Dortmund Hbf', category: 1, evaNumbers: [{ number: 8000080, isMain: true }] }] });
      return Response.json({ result: STADA });
    }) as unknown as typeof fetch;
    const cfg = { dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' };
    assert.deepEqual(await findStation('Zürich HB', cfg, f), { id: '8503000', name: 'Zürich HB' });
    assert.ok(urls.every((u) => !u.includes('deutschebahn')), 'Schweiz: keine Anfrage bei der DB');
    assert.deepEqual(await findStation('Dortmund Hbf', cfg, f), { id: '8000080', name: 'Dortmund Hbf' });
    assert.deepEqual(await findStation('Frankfurt(Main)Hbf', cfg, f), { id: '8000105', name: 'Frankfurt (Main) Hbf' }, 'nicht 8011068 von opendata');
    assert.ok(urls.at(-1)!.endsWith('/station-data/v2/stations?searchstring=Frankfurt*'));
    assert.equal(await findStation('Frankfurt(Main)Hbf', { dbClientId: null, dbApiKey: null }, f), null, 'ohne DB-Zugang kein Raten');
  });

  test('notices: delay from 5 minutes, back on time, cancellation once', () => {
    const item = { title: 'Zug nach Basel', details: { trainNumber: 'ICE 75' } };
    const base = { provider: 'db' as const, station: 'F', depScheduled: '2027-03-10T14:32', depRevised: '2027-03-10T14:49', delayMinutes: 17, cancelled: false, platform: '9', platformPlanned: '7', messages: ['Reparatur am Zug'] };
    assert.match(trainNotice(item, base, null)!.title, /ICE 75: \+17 min/);
    assert.match(trainNotice(item, base, null)!.body, /Grund: Reparatur am Zug/);
    assert.equal(trainNotice(item, { ...base, delayMinutes: 3, depRevised: '2027-03-10T14:35' }, null), null);
    assert.equal(trainNotice(item, { ...base, delayMinutes: 19 }, { notifiedDelay: 17, notifiedCancelled: false }), null);
    assert.match(trainNotice(item, { ...base, delayMinutes: 2 }, { notifiedDelay: 17, notifiedCancelled: false })!.title, /wieder pünktlich/);
    assert.match(trainNotice(item, { ...base, cancelled: true }, null)!.title, /fällt aus/);
    assert.equal(trainNotice(item, { ...base, cancelled: true }, { notifiedDelay: 0, notifiedCancelled: true }), null);
  });
});

describe('train status: tick and API', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  let dbItem = '';
  let sbbItem = '';
  const calls: string[] = [];
  let board: unknown = BOARD('2027-03-10T13:49:00Z', '9');
  const bodies: any[] = [];
  let keyOk = true;
  let stadaOk = true;
  const sent: { user: string; title: string; body: string }[] = [];
  const sender = { publicKey: 'K', async send(sub: { endpoint: string }, m: { title: string; body: string }) { sent.push({ user: sub.endpoint, title: m.title, body: m.body }); return { ok: true }; } };
  const trainFetch = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.includes('apis.deutschebahn.com')) {
      const h = (init?.headers ?? {}) as Record<string, string>;
      if (!keyOk || h['DB-Api-Key'] !== 'apikey-12345678') return new Response('no', { status: 401 });
      if (url.includes('/station-data/v2/stations')) return stadaOk ? Response.json({ total: 3, result: STADA }) : new Response('no', { status: 403 });
      if (init?.method !== 'POST' || !url.endsWith('/open-boards/v1/departures')) return new Response('', { status: 404 });
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (body.stopPlaceOrStation?.evaNumbers?.[0] !== '8000105') return Response.json({ departures: [] });
      return Response.json(body.timeWindow.timeEnd.startsWith('2027') ? board : { departures: [], meta: {} });
    }
    if (url.includes('transport.opendata.ch/v1/locations')) {
      // Real answer: a HAFAS id, not the DB EVA number 8000105.
      if (url.includes('Frankfurt')) return Response.json({ stations: [{ id: null, name: 'Frankfurt' }, { id: '8011068', name: 'Frankfurt(Main)Hbf' }] });
      return Response.json({ stations: [{ id: '8500010', name: 'Basel SBB' }] });
    }
    if (url.includes('transport.opendata.ch')) {
      return Response.json({
        station: { id: '8500010', name: 'Basel SBB' },
        stationboard: [{ category: 'IC', number: '61', stop: { departure: '2027-03-10T18:05:00+0100', delay: 0, platform: '10', prognosis: { platform: null } }, cancelled: true }],
      });
    }
    return new Response('', { status: 404 });
  }) as unknown as typeof fetch;

  before(async () => {
    ctx = await setup({ pushSender: sender as any, trainFetch });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Basel', kind: 'city' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
    dbItem = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'train', title: 'Frankfurt–Basel', startLocal: '2027-03-10T14:32', startTz: 'Europe/Berlin', details: { trainNumber: "ICE 75", from: "Frankfurt(Main)Hbf", to: "Basel SBB", platform: "7" } })).body.id;
    sbbItem = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'train', title: 'Basel–Zürich', startLocal: '2027-03-10T18:05', startTz: 'Europe/Zurich', details: { trainNumber: "IC 61", from: "Basel SBB", to: "Zürich HB" } })).body.id;
    for (const [t, ep] of [[admin, 'https://web.push.apple.com/admin'], [anna, 'https://web.push.apple.com/anna']] as const) {
      await ctx.call('POST', '/api/push/subscribe', t, { endpoint: ep, keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
      await ctx.call('PATCH', '/api/me/settings', t, { notifications: { enabled: true } });
    }
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  const tick = (iso: string) => runTrainTick({ db: db as any, defaultTz: 'Europe/Zurich', senders: { sender: sender as any, apns: null }, fetchFn: trainFetch }, Date.parse(iso));

  test('DB access: wrong keys are refused, right ones saved and never returned; only admins', async () => {
    assert.equal((await ctx.call('PUT', '/api/train-status/config', anna, { dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' })).status, 403);
    assert.equal((await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: 'client-1234' })).status, 400);
    const bad = await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: 'client-1234', dbApiKey: 'falsch-12345678' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /abgelehnt/);
    stadaOk = false;
    const noStada = await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' });
    assert.equal(noStada.status, 400);
    assert.match(noStada.body.error, /StaDa - Station Data/);
    stadaOk = true;
    const ok = await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { dbConfigured: true, dbClientHint: '…1234', sbb: true });
    assert.doesNotMatch(JSON.stringify((await ctx.call('GET', '/api/train-status/config', admin)).body), /apikey/);
  });

  test('outside the window nothing is asked', async () => {
    calls.length = 0;
    assert.equal(await tick('2027-03-10T09:00:00Z'), 0);
    assert.equal(calls.length, 0);
  });

  test('Deutsche Bahn: delay and new platform; everyone hears the delay, the platform goes into the entry', async () => {
    calls.length = 0;
    sent.length = 0;
    // 12:40 UTC = 13:40 Berlin, 52 min before departure; the SBB train (18:05) is not in its window yet.
    assert.equal(await tick('2027-03-10T12:40:00Z'), 1);
    assert.deepEqual(calls.map((u) => u.replace(/^https:\/\/[^/]+/, '')), ['/v1/locations?query=Frankfurt(Main)Hbf&type=station', '/db-api-marketplace/apis/station-data/v2/stations?searchstring=Frankfurt*', '/db-api-marketplace/apis/open-boards/v1/departures']);
    assert.deepEqual(bodies.at(-1).timeWindow, { timeStart: '2027-03-10T13:02:00.000Z', timeEnd: '2027-03-10T16:32:00.000Z' }, '30 min vor bis 3 h nach der Abfahrt');
    const s = (await ctx.call('GET', `/api/trips/${tripId}/train-status`, anna)).body;
    assert.equal(s.db, true);
    const live = s.trains[dbItem];
    assert.equal(live.provider, 'db');
    assert.equal(live.delayMinutes, 17);
    assert.equal(live.platform, '9');
    assert.equal(live.platformPlanned, '7');
    assert.equal(live.stopId, undefined, 'interne Kennungen bleiben drin');
    const item = (await ctx.call('GET', `/api/trips/${tripId}`, admin)).body.items.find((i: any) => i.id === dbItem);
    assert.equal(item.details.platform, '9');
    const delay = sent.filter((x) => /\+17 min/.test(x.title));
    assert.deepEqual(delay.map((x) => x.user).sort(), ['https://web.push.apple.com/admin', 'https://web.push.apple.com/anna']);
    assert.ok(sent.some((x) => /Gleis/.test(x.title + x.body)), 'Gleiswechsel wird angekündigt');
    assert.ok(sent.some((x) => /Gleis 9.*Laut Live-Zugstatus\./.test(x.body)), 'Quelle: Zugstatus');
    assert.ok(sent.every((x) => !/Flugstatus/.test(x.body)), 'kein „Flugstatus“ beim Zug');
  });

  test('the next check needs only the changes; nothing new = no notification', async () => {
    calls.length = 0;
    sent.length = 0;
    assert.equal(await tick('2027-03-10T12:46:00Z'), 1, 'nach 5 min wieder fällig');
    assert.deepEqual(calls.map((u) => u.replace(/^https:\/\/[^/]+/, '')), ['/db-api-marketplace/apis/open-boards/v1/departures'], 'Bahnhof schon bekannt');
    assert.equal(sent.length, 0);
    board = BOARD('2027-03-10T13:32:00Z', '9', true);
    await tick('2027-03-10T12:52:00Z');
    assert.equal(sent.filter((x) => /fällt aus/.test(x.title)).length, 2);
  });

  test('Swiss station: SBB without key, cancellation', async () => {
    sent.length = 0;
    calls.length = 0;
    // 16:30 UTC = 17:30 Zurich
    assert.equal(await tick('2027-03-10T16:30:00Z'), 1);
    assert.ok(calls.some((u) => u.includes('/locations?query=Basel%20SBB')), 'Bahnhof nachgeschlagen');
    assert.ok(calls.every((u) => !u.includes('deutschebahn')), 'Schweizer Bahnhof: keine Anfrage bei der DB');
    assert.ok(calls.some((u) => u.includes('transport.opendata.ch/v1/stationboard?station=Basel%20SBB')));
    const live = (await ctx.call('GET', `/api/trips/${tripId}/train-status`, admin)).body.trains[sbbItem];
    assert.equal(live.provider, 'sbb');
    assert.equal(live.cancelled, true);
    assert.equal(sent.filter((x) => /IC 61 fällt aus/.test(x.title)).length, 2);
  });

  test('without DB access, a German station has no live data (message instead of guessing)', async () => {
    await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: null, dbApiKey: null });
    db.prepare('DELETE FROM train_status').run();
    calls.length = 0;
    await tick('2027-03-10T12:40:00Z');
    assert.ok(calls.every((u) => !u.includes('deutschebahn')));
    const row = db.prepare('SELECT error FROM train_status WHERE item_id = ?').get(dbItem) as { error: string };
    assert.match(row.error, /nicht gefunden/);
  });
});

describe('deadlines and passport', () => {
  test('values, months, passport rule', () => {
    assert.deepEqual(deadlineValue('2027-03-01'), { date: '2027-03-01', time: null });
    assert.deepEqual(deadlineValue('2027-03-01T18:00'), { date: '2027-03-01', time: '18:00' });
    assert.equal(deadlineValue('bald'), null);
    assert.equal(addMonths('2027-08-31', 6), '2028-02-29');
    assert.equal(addMonths('2027-01-15', 6), '2027-07-15');
    assert.equal(passportCheck('2027-05-01', '2027-05-10')?.level, 'error');
    assert.deepEqual(passportCheck('2027-09-01', '2027-05-10'), { level: 'warning', needUntil: '2027-11-10', expiry: '2027-09-01' });
    assert.equal(passportCheck('2028-01-01', '2027-05-10'), null);
    assert.equal(passportCheck(null, '2027-05-10'), null);
  });

  test('deadlines of a trip: payment while open, cancellation, book until; sorted', () => {
    const base = { tripId: 't', startTz: null, endLocal: null, endTz: null, location: null, confirmation: null, provider: null, paidAmount: null, notes: null, cruiseDayId: null, infos: [], createdAt: '', updatedAt: '', currency: 'EUR' };
    const list = deadlinesOf(
      [
        { ...base, id: 'h', type: 'hotel', title: 'Hotel', startLocal: '2027-05-10', cost: 400, paymentStatus: 'open', dueDate: '2027-04-01', details: { cancelUntil: '2027-04-20T18:00' } },
        { ...base, id: 'x', type: 'excursion', title: 'Ausflug', startLocal: '2027-05-12', cost: 50, paymentStatus: 'paid', dueDate: null, details: { bookBy: '2027-03-15' } },
        { ...base, id: 'p', type: 'hotel', title: 'Bezahlt', startLocal: '2027-05-10', cost: 100, paymentStatus: 'paid', dueDate: '2027-02-01', details: {} },
      ] as any,
      [],
    );
    assert.deepEqual(list.map((d) => `${d.kind}:${d.id}:${d.date}${d.time ? ` ${d.time}` : ''}`), ['bookBy:x:2027-03-15', 'payment:h:2027-04-01', 'cancel:h:2027-04-20 18:00']);
  });

  test('the AI reads cancelUntil/bookBy into details only as a date', () => {
    const out = normalizeExtraction(
      {
        suggestedTripTitle: null, documentKind: 'Buchung', summary: '', cruise: null, warnings: [],
        items: [{ type: 'hotel', title: 'Hotel', startLocal: '2027-05-10', startTz: null, endLocal: null, endTz: null, location: null, confirmation: null, provider: null, cost: null, currency: null, notes: null, cruiseDayId: null, infos: [], confidence: 'high',
          details: [{ key: 'cancelUntil', value: '2027-04-20 18:00' }, { key: 'bookBy', value: '48 Stunden vorher' }, { key: 'room', value: 'Doppel' }] }],
      } as any,
      { today: '2027-01-01', defaultTz: 'Europe/Zurich', tripTitle: 'X', cruiseDays: [] },
      'm',
    );
    assert.deepEqual(out.items[0]!.details, { cancelUntil: '2027-04-20T18:00', room: 'Doppel' });
  });

  describe('API and reminders', () => {
    let ctx: Awaited<ReturnType<typeof setup>>;
    let db: DatabaseSync;
    let admin = '';
    let anna = '';
    let tripId = '';
    const sent: { user: string; title: string; body: string }[] = [];
    const sender = { publicKey: 'K', async send(sub: { endpoint: string }, m: { title: string; body: string }) { sent.push({ user: sub.endpoint, title: m.title, body: m.body }); return { ok: true }; } };

    before(async () => {
      ctx = await setup({ pushSender: sender as any });
      db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
      admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
      anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
      tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Lissabon', kind: 'city' })).body.trip.id;
      await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
      await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'hotel', title: 'Hotel Alfama', startLocal: '2027-05-10T15:00', endLocal: '2027-05-14T11:00', details: { cancelUntil: '2027-04-20' } });
      for (const [t, ep] of [[admin, 'https://web.push.apple.com/admin'], [anna, 'https://web.push.apple.com/anna']] as const) {
        await ctx.call('POST', '/api/push/subscribe', t, { endpoint: ep, keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
        await ctx.call('PATCH', '/api/me/settings', t, { notifications: { enabled: true } });
      }
    });
    after(async () => {
      db.close();
      await ctx.cleanup();
    });

    test('passport expiry is stored as a date only; readiness warns', async () => {
      assert.equal((await ctx.call('PATCH', '/api/me/settings', admin, { passportExpiry: '1.9.2027' })).status, 400);
      const s = await ctx.call('PATCH', '/api/me/settings', admin, { passportExpiry: '2027-09-01' });
      assert.equal(s.body.passportExpiry, '2027-09-01');
      assert.equal(s.body.notifications.deadlines, true);
      const r = (await ctx.call('GET', `/api/trips/${tripId}/readiness`, admin)).body;
      const p = r.points.find((x: any) => x.code === 'passport');
      assert.equal(p.level, 'warning');
      assert.equal(p.target, 'entry');
      assert.match(p.text, /14\.11\.2027/);
      // Anna has no passport date: no point for her.
      assert.equal((await ctx.call('GET', `/api/trips/${tripId}/readiness`, anna)).body.points.some((x: any) => x.code === 'passport'), false);
    });

    test('free cancellation shows in readiness 14 days before', async () => {
      const db2 = db;
      void db2;
      // The readiness check uses "today"; 2027-04-10 is 10 days before the deadline. Call the function directly.
      const { readiness } = await import('../src/extras.ts');
      const r = readiness(db as any, tripId, { defaultTz: 'Europe/Zurich', today: '2027-04-10', aiReview: false });
      assert.match(r.points.find((x) => x.code === 'deadlines_soon')!.text, /Hotel Alfama \(kostenlos stornierbar bis 2027-04-20\)/);
      assert.equal(readiness(db as any, tripId, { defaultTz: 'Europe/Zurich', today: '2027-03-01', aiReview: false }).points.some((x) => x.code === 'deadlines_soon'), false);
    });

    test('reminder 7 days before at 09:00 to owners and editors, once; passport warning within 120 days', async () => {
      const tick = (iso: string) => runDeadlineTick({ db: db as any, defaultTz: 'Europe/Zurich', senders: { sender: sender as any, apns: null } }, Date.parse(iso));
      sent.length = 0;
      assert.equal(await tick('2027-04-13T06:00:00Z'), 0, '08:00 Zürich, zu früh');
      // 2027-04-13 09:00 Zurich = 07:00 UTC; deadline 2027-04-20 = in 7 days. The trip starts in 27 days: passport too.
      const n = await tick('2027-04-13T07:01:00Z');
      assert.equal(n, 2);
      assert.deepEqual(sent.map((x) => x.user), ['https://web.push.apple.com/admin', 'https://web.push.apple.com/admin']);
      assert.match(sent[0]!.title, /Kostenlos stornieren nur noch bis in einer Woche/);
      assert.match(sent[0]!.body, /Hotel Alfama, kostenlos stornierbar bis 20\.04\.2027/);
      assert.match(sent[1]!.title, /Pass prüfen/);
      assert.equal(await tick('2027-04-13T07:03:00Z'), 0, 'nur einmal');
      // Switched off: nothing.
      await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { deadlines: false } });
      assert.equal(await tick('2027-04-19T07:01:00Z'), 0);
    });
  });
});

describe('Home Assistant', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  const posts: { url: string; body: any }[] = [];
  let haDown = false;
  const haFetch = (async (url: string, init?: RequestInit) => {
    if (haDown) throw new Error('ECONNREFUSED');
    posts.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;

  before(async () => {
    ctx = await setup({ haFetch });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' });
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Kreuzfahrt Norwegen', kind: 'city' })).body.trip.id;
    await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'parking', title: 'Parkhaus Hafen', startLocal: '2027-06-01T08:00', endLocal: '2027-06-08T12:00', confirmation: 'ABC123', cost: 99 });
    await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'hotel', title: 'Hotel', startLocal: '2027-06-07T15:00', endLocal: '2027-06-08T10:00' });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  test('state: next trip with departure, return and own car; away while it runs; nothing private', () => {
    const userId = (db.prepare("SELECT id FROM users WHERE username = 'philip'").get() as { id: string }).id;
    const before = haState(db as any, userId, 'Europe/Zurich', Date.parse('2027-05-31T06:00:00Z'));
    assert.equal(before.away, false);
    assert.deepEqual(before.trip, { title: 'Kreuzfahrt Norwegen', departureAt: '2027-06-01T06:00:00.000Z', returnAt: '2027-06-08T10:00:00.000Z', byCar: true });
    assert.equal(before.minutesToDeparture, 24 * 60);
    assert.doesNotMatch(JSON.stringify(before), /ABC123|99/);
    const during = haState(db as any, userId, 'Europe/Zurich', Date.parse('2027-06-03T12:00:00Z'));
    assert.equal(during.away, true);
    assert.equal(haState(db as any, userId, 'Europe/Zurich', Date.parse('2027-06-09T12:00:00Z')).trip, null, 'vorbei');
    assert.equal(haState(db as any, userId, 'Europe/Zurich', Date.parse('2027-01-01T12:00:00Z')).trip, null, 'mehr als 60 Tage voraus');
    assert.equal(webhookHint('http://ha.local:8123/api/webhook/reisebuch-abc12345'), 'http://ha.local:8123/api/webhook/…2345');
  });

  test('settings: only admins, address checked, saving sends once; the secret is never shown in full', async () => {
    assert.equal((await ctx.call('PUT', '/api/ha/config', anna, { webhookUrl: 'http://ha.local:8123/api/webhook/reisebuch-abc12345' })).status, 403);
    assert.equal((await ctx.call('PUT', '/api/ha/config', admin, { webhookUrl: 'http://ha.local:8123/irgendwas' })).status, 400);
    const r = await ctx.call('PUT', '/api/ha/config', admin, { webhookUrl: 'http://ha.local:8123/api/webhook/reisebuch-abc12345' });
    assert.equal(r.status, 200);
    assert.equal(r.body.configured, true);
    assert.equal(r.body.lastOk, true);
    assert.doesNotMatch(JSON.stringify(r.body), /abc12345/);
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.url, 'http://ha.local:8123/api/webhook/reisebuch-abc12345');
    assert.equal(posts[0]!.body.source, 'reisebuch');
    assert.equal(posts[0]!.body.ollama, null);
  });

  test('test send reports errors; status page shows them', async () => {
    haDown = true;
    const t = await ctx.call('POST', '/api/ha/test', admin);
    assert.equal(t.body.ok, false);
    assert.match(t.body.error, /nicht erreichbar/);
    assert.equal(t.body.sent.source, 'reisebuch');
    const st = (await ctx.call('GET', '/api/admin/status', admin)).body;
    assert.equal(st.homeAssistant.ok, false);
    assert.equal(st.train.db, false);
    haDown = false;
    assert.equal((await ctx.call('POST', '/api/ha/test', admin)).body.ok, true);
    assert.equal((await ctx.call('PUT', '/api/ha/config', admin, { webhookUrl: null })).body.configured, false);
    assert.equal((await ctx.call('GET', '/api/admin/status', admin)).body.homeAssistant, null);
  });
});
