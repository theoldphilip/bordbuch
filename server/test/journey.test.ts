/** 1.11.0: live buffer to flight/ship, next trains after a missed transfer, compensation claims, station names, screenshots of trains. */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import { bufferLevel, bufferNeed, bufferNotice, findBuffers, runBufferTick, type BufferData } from '../src/liveBuffer.ts';
import { claimText, mayBeEu261, runClaimTick, trainPercent } from '../src/claims.ts';
import { runConnectionTick } from '../src/trainConnections.ts';
import { parseTrainNumber, pickNextTrains, pickSbbTrains, pickStada, runTrainTick, stationScore } from '../src/trainStatus.ts';
import { runFlightTick } from '../src/flightStatus.ts';
import { normalizeExtraction, trainNumberText } from '../src/ai/normalize.ts';

const TZ = 'Europe/Berlin';
const base = { tripId: 't', startTz: TZ, endTz: TZ, location: null, confirmation: null, provider: null, cost: null, currency: null, notes: null, cruiseDayId: null, infos: [], createdAt: '', updatedAt: '' };
const item = (id: string, type: string, start: string, end: string | null, details: Record<string, unknown> = {}, more = {}) => ({ ...base, id, type, title: id, startLocal: start, endLocal: end, details, ...more }) as any;
const D = '2027-05-08T';
const ICE = item('ice', 'train', `${D}08:00`, `${D}11:00`, { trainNumber: 'ICE 517', from: 'Köln Hbf', to: 'Hamburg Hbf' });
const LX = item('lx', 'flight', `${D}14:00`, `${D}16:00`, { flightNumber: 'LX 1726', from: 'HAM', to: 'FCO' });
const cruise = (allAboard: string | null, departure: string | null = null) => [{ id: 'c', shipName: 'Aurora', days: [{ id: 'd1', date: '2027-05-08', kind: 'embarkation', timezone: TZ, arrival: '12:00', departure, allAboard }] }] as any;

describe('live buffer: rules', () => {
  test('pairs: next flight, else the ship; a taxi in between adds its time', () => {
    const [p] = findBuffers([LX, ICE], [], TZ);
    assert.equal(p!.targetId, 'lx');
    assert.equal(p!.plannedMinutes, 180);
    assert.equal(p!.baseNeed, 120 * 60_000);
    const taxi = item('taxi', 'transfer', `${D}11:20`, `${D}11:50`);
    const [s] = findBuffers([ICE, taxi], cruise('16:00'), TZ);
    assert.deepEqual([s!.kind, s!.name, s!.label, s!.plannedMinutes, s!.rideMinutes], ['ship', 'Aurora', 'Alle an Bord', 300, 30]);
    assert.equal(findBuffers([ICE], cruise(null, '17:00'), TZ)[0]!.atLocal, `${D}16:30`, 'ohne „Alle an Bord“: 30 min vor Abfahrt');
  });
  test('no pair: same-station trains, other airport, more than 8 h, no arrival time or number', () => {
    const next = item('n', 'train', `${D}11:20`, `${D}12:00`, { trainNumber: 'RE 7', from: 'Hamburg Hbf', to: 'Kiel Hbf' });
    assert.equal(findBuffers([ICE, next], [], TZ).length, 0);
    const fl = item('f1', 'flight', `${D}08:00`, `${D}10:00`, { flightNumber: 'LX 1', from: 'ZRH', to: 'CDG' });
    assert.equal(findBuffers([fl, LX], [], TZ).length, 0);
    assert.equal(findBuffers([ICE, { ...LX, startLocal: `${D}20:00`, endLocal: `${D}22:00` }], [], TZ).length, 0);
    assert.equal(findBuffers([{ ...ICE, endLocal: null }, LX], [], TZ).length, 0);
    assert.equal(findBuffers([{ ...ICE, details: { to: 'x' } }, LX], [], TZ).length, 0);
  });
  test('levels: only a real loss warns, the ride counts, the personal need counts', () => {
    const n = bufferNeed({ baseNeed: 120 * 60_000, rideMinutes: 30 });
    assert.equal(n.used, 150 * 60_000);
    assert.equal(bufferLevel({ minutes: 160, plannedMinutes: 300, rideMinutes: 30 }, n), 'ok');
    assert.equal(bufferLevel({ minutes: 149, plannedMinutes: 300, rideMinutes: 30 }, n), 'tight');
    assert.equal(bufferLevel({ minutes: 115, plannedMinutes: 120, rideMinutes: 30 }, n), 'ok', 'nur 5 min weniger als geplant');
    assert.equal(bufferLevel({ minutes: 29, plannedMinutes: 300, rideMinutes: 30 }, n), 'missed');
    const slow = bufferNeed({ baseNeed: 120 * 60_000, rideMinutes: 30 }, { enabled: true, factor: 1.5, extraMinutes: 0 });
    assert.equal(slow.used, 210 * 60_000);
    assert.equal(bufferLevel({ minutes: 160, plannedMinutes: 300, rideMinutes: 30 }, slow), 'tight');
  });
  test('texts', () => {
    const d = { kind: 'ship', name: 'Aurora', label: 'Alle an Bord', arrRevised: `${D}14:50`, arrDelay: 230, estimated: false, target: `${D}16:00`, minutes: 70, rideMinutes: 0, baseNeed: 120 * 60_000 } as BufferData;
    const need = bufferNeed(d, { enabled: true, factor: 1.5, extraMinutes: 0 });
    assert.deepEqual(bufferNotice(ICE, d, 'tight', 'ok', need), { title: '⚠️ Puffer wird knapp: Aurora', body: 'ICE 517 kommt 14:50 an (+230 min). Bis Alle an Bord Aurora (16:00) bleiben 1 h 10 min (nötig: 2 h normal, 3 h persönlich).' });
    assert.match(bufferNotice(ICE, { ...d, minutes: -5 }, 'missed', 'tight', need)!.body, /Reederei/);
    assert.equal(bufferNotice(ICE, d, 'tight', 'missed', need), null);
    assert.match(bufferNotice(ICE, d, 'ok', 'tight', need)!.title, /reicht wieder/);
  });
});

describe('next trains', () => {
  const dep = (n: number, time: string, over: any = {}) => ({ evaNumber: '8000041', journeyId: `j${n}`, timeSchedule: `${D}${time}:00+02:00`, time: `${D}${time}:00+02:00`, platform: { name: '4' }, transport: { category: 'ICE', journeyNumber: n, via: [{ evaNumber: '8000261' }], ...(over.transport ?? {}) }, journeyInfo: { destination: { evaNumber: '8000999' }, ...(over.info ?? {}) }, ...(over.top ?? {}) });
  const target = { id: '8000261', name: 'München Hbf' };
  test('only trains that stop at the target, sorted, without the missed, cancelled or earlier ones', () => {
    const body = { departures: [
      dep(5, '18:30'), dep(1, '16:10'), dep(1013, '16:40'), dep(2, '17:02'), dep(3, '16:50', { top: { cancelled: true } }),
      dep(4, '16:45', { transport: { via: [] } }), dep(6, '17:30', { transport: { via: [{ evaNumber: '8000261', cancelled: true }] } }), dep(7, '19:00'),
    ] };
    assert.deepEqual(pickNextTrains(body, target, `${D}16:36`, TZ, '1013').map((t) => `${t.train} ${t.time.slice(11)} ${t.platform}`), ['ICE 2 17:02 4', 'ICE 5 18:30 4']);
  });
  test('destination by name when the number differs; a train that ends early does not count', () => {
    const names = [{ evaNumber: '8098261', localizedNames: [{ language: 'deu', name: 'München Hbf Gl.27-36' }] }];
    const go = (info: any) => pickNextTrains({ stopPlaces: names, departures: [dep(8, '17:00', { transport: { via: [] }, info })] }, target, `${D}16:36`, TZ, null).length;
    assert.equal(go({ destination: { evaNumber: '8098261' } }), 1);
    assert.equal(go({ destination: { evaNumber: '8098261' }, differingDestination: { evaNumber: '8000001' } }), 0);
  });
  test('SBB: direct connections only', () => {
    const c = (n: string, t: string, rides = 1) => ({ sections: Array.from({ length: rides }, () => ({ journey: { category: 'IC', number: n }, departure: { departure: `${D}${t}:00+0200`, platform: '7' } })) });
    assert.deepEqual(pickSbbTrains({ connections: [c('8', '10:00'), c('9', '10:30', 2), c('10', '11:00')] }, `${D}09:50`, '8'), [{ train: 'IC 10', time: `${D}11:00`, platform: '7' }]);
  });
});

describe('names and numbers', () => {
  test('Frankfurt airport in the spellings of the ticket and of StaDa', () => {
    for (const n of ['Frankfurt(M) Flughafen Fernbf', 'Frankfurt am Main Flughafen Fernbahnhof', 'Frankfurt a.M. Flughafen Fernbf']) {
      for (const st of ['Frankfurt (Main) Flughafen Fernbahnhof', 'Frankfurt (M) Flughafen Fernbf', 'Frankfurt am Main Flughafen Fernbahnhof']) assert.equal(stationScore(n, st), 2, `${n} / ${st}`);
    }
    const st = (name: string, number: number) => ({ name, category: 1, evaNumbers: [{ number, isMain: true }] });
    const list = { result: [st('Frankfurt (Main) Hbf', 8000105), st('Frankfurt (Main) Flughafen Regionalbahnhof', 8070004), st('Frankfurt (Main) Flughafen Fernbahnhof', 8070003), st('Frankfurt (Oder)', 8010113)] };
    assert.equal(pickStada(list, 'Frankfurt(M) Flughafen Fernbf')!.id, '8070003');
    assert.equal(pickStada(list, 'Frankfurt(Main)Hbf')!.id, '8000105');
    assert.equal(pickStada(list, 'Frankfurt (Oder)')!.id, '8010113');
  });
  test('line and train number', () => {
    assert.deepEqual(parseTrainNumber('RE6 (89726)'), { category: 'RE', number: '89726' });
    assert.deepEqual(parseTrainNumber('RE 6 (Zug 89726)'), { category: 'RE', number: '89726' });
    assert.deepEqual(parseTrainNumber('IC 8 (Richtung Bern)'), { category: 'IC', number: '8' });
    assert.deepEqual(['RE6 (89726)', 'ICE1013', 'ICE 1013', 'Nachtzug'].map(trainNumberText), ['RE 89726', 'ICE 1013', 'ICE 1013', 'Nachtzug']);
  });
  test('train from a picture: platform as a plain number, no platform as seat, no train number as provider (1.11.2)', () => {
    const run = (provider: string, details: Record<string, string>) => {
      const item: any = { type: 'train', title: 'A → B', startLocal: '2027-02-20T09:12', startTz: null, endLocal: null, endTz: null, location: null, confirmation: null, provider, cost: null, currency: null, notes: null, cruiseDayId: null, details: Object.entries(details).map(([key, value]) => ({ key, value })), infos: [], confidence: 'high' };
      const i = normalizeExtraction({ suggestedTripTitle: null, documentKind: 'x', summary: '', items: [item], cruise: null, warnings: [] }, { today: '2027-02-01', defaultTz: 'Europe/Zurich', tripTitle: 'T', cruiseDays: [] }, 'm').items[0]!;
      return [i.provider, i.details];
    };
    assert.deepEqual(run('RE6 (89726)', { platform: 'Gl. 10', seat: 'Gl. 5' }), [null, { platform: '10' }]);
    assert.deepEqual(run('SBB', { platform: 'Gleis 7A', seat: 'Wagen 5, Platz 61' }), ['SBB', { platform: '7A', seat: 'Wagen 5, Platz 61' }]);
    assert.deepEqual(run('Deutsche Bahn', { platform: 'n/a', seat: 'n/a' }), ['Deutsche Bahn', {}]);
  });
});

describe('claims: rules', () => {
  test('thresholds, Europe, texts', () => {
    assert.deepEqual([59, 60, 119, 120].map(trainPercent), [null, 25, 25, 50]);
    assert.ok(mayBeEu261({ startTz: 'America/New_York', endTz: 'Europe/Zurich' }, TZ));
    assert.ok(!mayBeEu261({ startTz: 'America/New_York', endTz: 'Asia/Tokyo' }, TZ));
    assert.match(claimText({ kind: 'train', reason: 'late', delayMinutes: 72, estimated: false, percent: 25 }), /^1 h 12 min später am Ziel\. Dafür gibt es 25 %/);
    assert.match(claimText({ kind: 'train', reason: 'missed', delayMinutes: null, estimated: false, percent: null }), /^Anschluss verpasst\. Warst du/);
    assert.match(claimText({ kind: 'flight', reason: 'late', delayMinutes: 200, estimated: false, percent: null }), /250 bis 600/);
  });
});

describe('journey: ticks and API', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  const ids: Record<string, string> = {};
  const sent: { user: string; title: string; body: string }[] = [];
  const sender = { publicKey: 'K', async send(sub: { endpoint: string }, m: any) { sent.push({ user: sub.endpoint.split('/').at(-1)!, title: m.title, body: m.body }); return { ok: true }; } };
  // Hamm → Bochum (RE), Bochum → München (ICE), München → Rom (flight), then the ship.
  let reArr = '10:17';
  let iceArr = '15:40';
  let iceOnBoard = true;
  const e = (eva: string, cat: string, num: number, sched: string, time: string, via: string[] = []) => ({ evaNumber: eva, journeyId: `${cat}${num}`, timeSchedule: `${D}${sched}:00+02:00`, time: `${D}${time}:00+02:00`, platform: { name: '4' }, transport: { category: cat, journeyNumber: num, via: via.map((evaNumber) => ({ evaNumber })) } });
  const trainFetch = (async (url: string, init?: RequestInit) => {
    if (url.includes('transport.opendata.ch')) return Response.json({ stations: [] });
    if (url.includes('/station-data/')) {
      const all: [string, number][] = [['Hamm (Westf) Hbf', 8000149], ['Bochum Hbf', 8000041], ['München Hbf', 8000261]];
      return Response.json({ result: all.map(([name, number]) => ({ name, category: 1, evaNumbers: [{ number, isMain: true }] })) });
    }
    const eva = JSON.parse(String(init?.body)).stopPlaceOrStation.evaNumbers[0];
    if (url.endsWith('/arrivals')) {
      return Response.json({ arrivals: eva === '8000041' ? [e(eva, 'RE', 89726, '10:17', reArr)] : eva === '8000261' && iceOnBoard ? [e(eva, 'ICE', 1013, '15:40', iceArr)] : [] });
    }
    return Response.json({ departures: eva === '8000149' ? [e(eva, 'RE', 89726, '09:44', '09:44')] : [e(eva, 'ICE', 1013, '10:24', '10:24', ['8000261']), e(eva, 'ICE', 517, '11:02', '11:05', ['8000261']), e(eva, 'ICE', 9, '10:59', '10:59', ['8000149'])] });
  }) as unknown as typeof fetch;
  let flightLive: any = null;
  const client = { status: async () => flightLive, check: async () => {} };
  const senders = { sender: sender as any, apns: null };
  const at = (hhmm: string, day = '2027-05-08') => Date.parse(`${day}T${hhmm}:00+02:00`);
  const tick = async (now: number) => {
    const o = { db: db as any, defaultTz: 'Europe/Zurich', senders, fetchFn: trainFetch };
    await runFlightTick({ db: db as any, defaultTz: 'Europe/Zurich', client: client as any, senders, monthlyLimit: 9999 }, now);
    await runTrainTick(o, now);
    await runConnectionTick(o, now);
    await runBufferTick(o, now);
    return runClaimTick(o, now);
  };
  const buffers = async (t = admin) => (await ctx.call('GET', `/api/trips/${tripId}/live-buffers`, t)).body.buffers;

  before(async () => {
    ctx = await setup({ pushSender: sender as any, trainFetch });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'P', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('train_config', ?)").run(JSON.stringify({ dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' }));
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom', kind: 'cruise' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
    const add = async (key: string, body: any) => (ids[key] = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { title: key, startTz: TZ, endTz: TZ, ...body })).body.id);
    await add('re', { type: 'train', startLocal: `${D}09:44`, endLocal: `${D}10:17`, details: { trainNumber: 'RE 89726', from: 'Hamm(Westf)Hbf', to: 'Bochum Hbf' } });
    await add('ice', { type: 'train', startLocal: `${D}10:24`, endLocal: `${D}15:40`, details: { trainNumber: 'ICE 1013', from: 'Bochum Hbf', to: 'München Hbf' } });
    await add('lh', { type: 'flight', startLocal: `${D}18:30`, endLocal: `${D}20:00`, endTz: 'Europe/Rome', details: { flightNumber: 'LH 1846', from: 'MUC', to: 'FCO' } });
    for (const [t, n] of [[admin, 'admin'], [anna, 'anna']] as const) {
      await ctx.call('POST', '/api/push/subscribe', t, { endpoint: `https://web.push.apple.com/${n}`, keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
      await ctx.call('PATCH', '/api/me/settings', t, { notifications: { enabled: true } });
    }
  });
  after(async () => { db.close(); await ctx.cleanup(); });

  test('missed transfer: the message names the next train to München', async () => {
    reArr = '10:30';
    await tick(at('10:00'));
    const m = sent.filter((x) => /wird nicht erreicht/.test(x.title));
    assert.equal(m.length, 2);
    assert.match(m[0]!.body, /Nächster: ICE 517 um 11:05, Gl\. 4\./);
    const c = (await ctx.call('GET', `/api/trips/${tripId}/train-status`, admin)).body.connections[ids.re!];
    assert.deepEqual(c.alternatives.map((a: any) => a.train), ['ICE 517']);
    assert.equal(c.stationId, undefined);
  });

  test('ICE late: buffer to the flight 1 h 30 min instead of 2 h; one message, then quiet; all clear', async () => {
    sent.length = 0;
    await tick(at('13:00'));
    assert.equal((await buffers())[ids.ice!].level, 'ok');
    assert.equal(sent.filter((x) => /Puffer/.test(x.title)).length, 0);
    iceArr = '17:00';
    await tick(at('13:20'));
    const b = (await buffers())[ids.ice!];
    assert.deepEqual([b.level, b.minutes, b.plannedMinutes, b.arrDelay, b.needMinutes, b.name], ['tight', 90, 170, 80, 120, 'LH 1846']);
    assert.equal(b.notified, undefined);
    assert.equal(sent.filter((x) => /Puffer wird knapp: LH 1846/.test(x.title)).length, 2);
    await tick(at('13:40'));
    assert.equal(sent.filter((x) => /Puffer/.test(x.title)).length, 2);
    iceArr = '15:45';
    await tick(at('14:00'));
    assert.equal(sent.filter((x) => /reicht wieder/.test(x.title)).length, 2);
  });

  test('claim: after a missed transfer the journey is unclear, only editors are told, once', async () => {
    sent.length = 0;
    iceArr = '16:50';
    assert.equal(await tick(at('16:00')), 0, 'noch unterwegs');
    iceOnBoard = false; // left the board: the last real arrival counts
    assert.equal(await tick(at('17:10')), 1);
    assert.deepEqual(sent.filter((x) => /Entschädigung/.test(x.title)).map((x) => x.user), ['admin']);
    assert.equal(await tick(at('17:40')), 0);
    const { claims } = (await ctx.call('GET', `/api/trips/${tripId}/costs`, admin)).body;
    assert.equal(claims.length, 1);
    assert.deepEqual([claims[0].itemId, claims[0].reason, claims[0].percent, claims[0].deadline], [ids.ice, 'missed', null, '2027-08-08']);
  });

  test('without a missed transfer the arrival decides: 70 min = 25 %', async () => {
    db.exec("DELETE FROM claims; DELETE FROM train_connections;");
    iceOnBoard = true;
    assert.equal(await tick(at('17:10')), 1);
    const [c] = (await ctx.call('GET', `/api/trips/${tripId}/costs`, admin)).body.claims;
    assert.deepEqual([c.reason, c.percent, c.delayMinutes, c.estimated], ['late', 25, 70, false]);
    db.exec('DELETE FROM claims');
    iceArr = '16:30';
    assert.equal(await tick(at('17:10')), 0, '50 min reichen nicht');
  });

  test('flight 3 h 20 late: watched until it lands, claim afterwards; tick off, viewers may not', async () => {
    sent.length = 0;
    flightLive = { status: 'Delayed', cancelled: false, diverted: false, depScheduled: `${D}18:30`, depRevised: `${D}21:50`, arrScheduled: `${D}20:00`, arrRevised: `${D}23:10`, delayMinutes: 200 };
    await tick(at('20:30'));
    flightLive = { ...flightLive, arrRevised: `${D}23:20` };
    await tick(at('21:30'));
    assert.equal(sent.filter((x) => /Entschädigung/.test(x.title)).length, 0);
    assert.equal(await tick(at('00:10', '2027-05-09')), 1);
    const list = (await ctx.call('GET', `/api/trips/${tripId}/costs`, admin)).body.claims;
    const c = list.find((x: any) => x.itemId === ids.lh);
    assert.deepEqual([c.kind, c.delayMinutes, c.deadline], ['flight', 200, null], 'letzter Stand nach der geplanten Ankunft');
    const url = `/api/trips/${tripId}/claims/${ids.lh}`;
    assert.equal((await ctx.call('PUT', url, anna, { status: 'done' })).status, 403);
    assert.equal((await ctx.call('PUT', url, admin, { status: 'done' })).body.claims[0].status, 'done');
    assert.equal((await ctx.call('PUT', url, admin, { status: 'dismissed' })).body.claims.length, 0);
    assert.equal((await ctx.call('PUT', `/api/trips/${tripId}/claims/${ids.re}`, admin, { status: 'done' })).status, 404);
  });
});
