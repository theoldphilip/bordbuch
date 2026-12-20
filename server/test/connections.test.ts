/** 1.9.0: transfers between two trains (arrival of the first against departure of the next). */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import { connectionLevel, connectionNotice, findConnections, runConnectionTick, TRANSFER_MIN } from '../src/trainConnections.ts';
import { runTrainTick } from '../src/trainStatus.ts';
import { needOf } from '../src/timeline.ts';

const MIN = 60_000;
const base = { tripId: 't', startTz: 'Europe/Berlin', endTz: 'Europe/Berlin', location: null, confirmation: null, provider: null, cost: null, currency: null, notes: null, cruiseDayId: null, infos: [], createdAt: '', updatedAt: '' };
const train = (id: string, number: string, from: string, to: string, start: string, end: string | null) =>
  ({ ...base, id, type: 'train', title: `${number} ${from}–${to}`, startLocal: start, endLocal: end, details: { trainNumber: number, from, to } }) as any;

const RE = train('a', 'RE 89726', 'Hamm(Westf)Hbf', 'Bochum Hbf', '2027-03-10T15:44', '2027-03-10T16:17');
const ICE = train('b', 'ICE 1013', 'Bochum Hbf', 'München Hbf', '2027-03-10T16:24', '2027-03-10T21:40');

describe('transfers: rules', () => {
  test('a transfer needs the next train from the arrival station within 3 h', () => {
    const pairs = findConnections([ICE, RE], 'Europe/Zurich');
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0]!.from.id, 'a');
    assert.equal(pairs[0]!.plannedMinutes, 7);
    assert.equal(findConnections([RE, { ...ICE, details: { ...ICE.details, from: 'Dortmund Hbf' } }], 'Europe/Zurich').length, 0, 'anderer Bahnhof');
    assert.equal(findConnections([RE, { ...ICE, startLocal: '2027-03-10T19:30' }], 'Europe/Zurich').length, 0, 'mehr als 3 h');
    assert.equal(findConnections([{ ...RE, endLocal: null }, ICE], 'Europe/Zurich').length, 0, 'ohne Ankunftszeit');
  });

  test('levels: tight only when shorter than planned and than 5 min (or the personal time), missed below 0', () => {
    const normal = needOf(TRANSFER_MIN);
    const slow = needOf(TRANSFER_MIN, { enabled: true, factor: 2, extraMinutes: 0 });
    assert.equal(slow.used, 10 * MIN);
    assert.equal(connectionLevel(7, 7, normal), 'ok');
    assert.equal(connectionLevel(1, 7, normal), 'tight');
    assert.equal(connectionLevel(6, 7, normal), 'ok');
    assert.equal(connectionLevel(6, 7, slow), 'tight', 'persönlicher Zeitbedarf');
    assert.equal(connectionLevel(4, 4, normal), 'ok', 'schon so geplant: kein Alarm unterwegs');
    assert.equal(connectionLevel(-3, 7, normal), 'missed');
  });

  test('notices: worse = message, better but still tight = quiet, back to ok = all clear', () => {
    const d = { station: 'Bochum Hbf', arrRevised: '2027-03-10T16:23', arrDelay: 6, estimated: false, depRevised: '2027-03-10T16:24', minutes: 1 };
    const n = needOf(TRANSFER_MIN, { enabled: true, factor: 2, extraMinutes: 0 });
    const tight = connectionNotice({ from: RE, to: ICE }, d, 'tight', 'ok', n)!;
    assert.equal(tight.title, '⚠️ Anschluss in Gefahr: Bochum Hbf');
    assert.equal(tight.body, 'RE 89726 kommt 16:23 an (+6 min), ICE 1013 fährt 16:24. Nur noch 1 min zum Umsteigen (nötig: 5 min normal, 10 min persönlich).');
    assert.match(connectionNotice({ from: RE, to: ICE }, { ...d, minutes: -6 }, 'missed', 'tight', n)!.title, /wird nicht erreicht/);
    assert.equal(connectionNotice({ from: RE, to: ICE }, d, 'tight', 'missed', n), null);
    assert.equal(connectionNotice({ from: RE, to: ICE }, d, 'tight', 'tight', n), null);
    assert.match(connectionNotice({ from: RE, to: ICE }, { ...d, minutes: 7 }, 'ok', 'tight', n)!.title, /wieder sicher/);
    assert.equal(connectionNotice({ from: RE, to: ICE }, d, 'ok', 'ok', n), null);
  });
});

/** OpenBoards answers at Hamm (RE departs) and Bochum (ICE departs, RE arrives). */
const entry = (eva: string, id: string, cat: string, num: number, sched: string, time: string, platform: string) => ({
  evaNumber: eva, journeyId: id, timeSchedule: sched, time, timeType: 'REAL', platformSchedule: { name: platform }, platform: { name: platform },
  transport: { category: cat, journeyNumber: num, line: { name: cat === 'RE' ? 'RE6' : null } },
});

describe('transfers: tick and API', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  let reId = '';
  let arrival = '2027-03-10T16:23:00+01:00';
  const sent: { user: string; title: string; body: string }[] = [];
  const posts: string[] = [];
  const sender = { publicKey: 'K', async send(sub: { endpoint: string }, m: { title: string; body: string }) { sent.push({ user: sub.endpoint, title: m.title, body: m.body }); return { ok: true }; } };
  const trainFetch = (async (url: string, init?: RequestInit) => {
    if (url.includes('transport.opendata.ch')) return Response.json({ stations: [] });
    if (url.includes('/station-data/v2/stations')) {
      if (url.includes('Hamm')) return Response.json({ result: [{ name: 'Hamm (Westf) Hbf', category: 2, evaNumbers: [{ number: 8000149, isMain: true }] }] });
      return Response.json({ result: [{ name: 'Bochum Hbf', category: 2, evaNumbers: [{ number: 8000041, isMain: true }] }] });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const eva = body.stopPlaceOrStation?.evaNumbers?.[0];
    posts.push(`${url.split('/v1')[1]} ${eva}`);
    if (url.endsWith('/arrivals')) {
      return Response.json({ arrivals: eva === '8000041' ? [entry('8000041', 'j-re', 'RE', 89726, '2027-03-10T16:17:00+01:00', arrival, '3')] : [] });
    }
    if (eva === '8000149') return Response.json({ departures: [entry('8000149', 'j-re', 'RE', 89726, '2027-03-10T15:44:00+01:00', '2027-03-10T15:50:00+01:00', '10')] });
    return Response.json({ departures: [entry('8000041', 'j-ice', 'ICE', 1013, '2027-03-10T16:24:00+01:00', '2027-03-10T16:24:00+01:00', '4')] });
  }) as unknown as typeof fetch;

  before(async () => {
    ctx = await setup({ pushSender: sender as any, trainFetch });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    await ctx.call('PUT', '/api/train-status/config', admin, { dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' }).catch(() => {});
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('train_config', ?)").run(JSON.stringify({ dbClientId: 'client-1234', dbApiKey: 'apikey-12345678' }));
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'München', kind: 'city' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
    reId = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'train', title: 'Hamm–Bochum', startLocal: '2027-03-10T15:44', endLocal: '2027-03-10T16:17', startTz: 'Europe/Berlin', details: { trainNumber: 'RE 89726', from: 'Hamm(Westf)Hbf', to: 'Bochum Hbf' } })).body.id;
    await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'train', title: 'Bochum–München', startLocal: '2027-03-10T16:24', endLocal: '2027-03-10T21:40', startTz: 'Europe/Berlin', details: { trainNumber: 'ICE 1013', from: 'Bochum Hbf', to: 'München Hbf' } });
    for (const [t, ep] of [[admin, 'https://web.push.apple.com/admin'], [anna, 'https://web.push.apple.com/anna']] as const) {
      await ctx.call('POST', '/api/push/subscribe', t, { endpoint: ep, keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
      await ctx.call('PATCH', '/api/me/settings', t, { notifications: { enabled: true } });
    }
    await ctx.call('PATCH', '/api/me/settings', anna, { pace: { enabled: true, factor: 2, extraMinutes: 0 } });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  const tick = async (iso: string) => {
    const opts = { db: db as any, defaultTz: 'Europe/Zurich', senders: { sender: sender as any, apns: null }, fetchFn: trainFetch };
    await runTrainTick(opts, Date.parse(iso));
    return runConnectionTick(opts, Date.parse(iso));
  };
  const transfer = async (token: string) => (await ctx.call('GET', `/api/trips/${tripId}/train-status`, token)).body.connections[reId];

  test('arrival 6 min late: 1 min left, everyone is warned; the arrival comes from the board of the transfer station', async () => {
    // 15:00 UTC = 16:00 Berlin, the RE is on its way.
    assert.equal(await tick('2027-03-10T15:00:00Z'), 1);
    assert.ok(posts.includes('/arrivals 8000041'), 'Ankunftstafel Bochum');
    const c = await transfer(admin);
    assert.equal(c.minutes, 1);
    assert.equal(c.plannedMinutes, 7);
    assert.equal(c.arrDelay, 6);
    assert.equal(c.estimated, false);
    assert.equal(c.level, 'tight');
    assert.equal(c.station, 'Bochum Hbf');
    assert.equal(c.notified, undefined, 'interne Felder bleiben drin');
    const warn = sent.filter((x) => /Anschluss in Gefahr/.test(x.title));
    assert.deepEqual(warn.map((x) => x.user).sort(), ['https://web.push.apple.com/admin', 'https://web.push.apple.com/anna']);
  });

  test('nothing new = no second message; still due every 5 minutes', async () => {
    sent.length = 0;
    assert.equal(await tick('2027-03-10T15:02:00Z'), 0, 'noch nicht fällig');
    assert.equal(await tick('2027-03-10T15:05:00Z'), 1);
    assert.equal(sent.filter((x) => /Anschluss/.test(x.title)).length, 0);
  });

  test('later 1 min late: all clear for the normal pace, Anna (personal time) stays warned', async () => {
    sent.length = 0;
    arrival = '2027-03-10T16:18:00+01:00';
    await tick('2027-03-10T15:10:00Z');
    assert.equal((await transfer(admin)).level, 'ok');
    const a = await transfer(anna);
    assert.equal(a.level, 'tight');
    assert.equal(a.needMinutes, 10);
    assert.deepEqual(sent.filter((x) => /wieder sicher/.test(x.title)).map((x) => x.user), ['https://web.push.apple.com/admin']);
    assert.equal(sent.filter((x) => x.user.endsWith('anna')).length, 0);
  });

  test('arrival after the departure: missed', async () => {
    sent.length = 0;
    arrival = '2027-03-10T16:31:00+01:00';
    await tick('2027-03-10T15:15:00Z');
    assert.equal((await transfer(admin)).level, 'missed');
    assert.equal(sent.filter((x) => /wird nicht erreicht/.test(x.title)).length, 2);
  });
});
