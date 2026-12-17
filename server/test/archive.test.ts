import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup } from './helpers.ts';
import { runReminderTick } from '../src/reminderRunner.ts';
import { runAutoArchiveTick } from '../src/routes/extras.ts';
import { toInstant } from '../src/timeline.ts';
import type { PushSender } from '../src/push.ts';

describe('archive (per member)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let t1 = '';
  let t2 = '';
  const sent: string[] = [];
  const sender: PushSender = { publicKey: 'K', async send(_t, m) { sent.push(m.title); return { ok: true }; } };

  before(async () => {
    ctx = await setup({ pushSender: sender });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    t1 = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom 2025' })).body.trip.id;
    t2 = (await ctx.call('POST', '/api/trips', admin, { title: 'Mittelmeer' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${t1}/members/${annaId}`, admin, { role: 'viewer' });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  const list = async (token: string) => (await ctx.call('GET', '/api/trips', token)).body as any[];

  test('archiving hides the trip only for me; it can be brought back', async () => {
    assert.equal((await ctx.call('PUT', `/api/trips/${t1}/archive`, anna)).status, 200, 'auch Betrachter dürfen für sich archivieren');
    assert.equal((await list(anna)).find((t) => t.id === t1).archived, true);
    assert.equal((await list(admin)).find((t) => t.id === t1).archived, false, 'für die anderen bleibt sie');
    assert.equal((await ctx.call('GET', `/api/trips/${t1}`, anna)).body.archived, true);
    await ctx.call('DELETE', `/api/trips/${t1}/archive`, anna);
    assert.equal((await list(anna)).find((t) => t.id === t1).archived, false);
  });

  test('several at once; trips of others are refused', async () => {
    assert.equal((await ctx.call('POST', '/api/trips/archive', admin, { tripIds: [t1, t2] })).status, 200);
    assert.ok((await list(admin)).every((t) => t.archived && t.archivedAt));
    assert.equal((await ctx.call('POST', '/api/trips/archive', anna, { tripIds: [t2] })).status, 404, 'nicht Mitglied');
    await ctx.call('POST', '/api/trips/archive', admin, { tripIds: [t1, t2], archived: false });
    assert.ok((await list(admin)).every((t) => !t.archived));
  });

  test('archived trips send no reminders', async () => {
    await ctx.call('POST', `/api/trips/${t2}/cruises`, admin, { shipName: 'MS Aurora', days: [{ date: '2027-05-11', kind: 'port', portName: 'Neapel', timezone: 'Europe/Rome', allAboard: '17:30' }] });
    await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { enabled: true } });
    await ctx.call('POST', '/api/push/subscribe', admin, { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
    const fire = toInstant('2027-05-11T17:30', 'Europe/Rome') - 60 * 60_000;
    await ctx.call('PUT', `/api/trips/${t2}/archive`, admin);
    assert.equal(await runReminderTick({ db: db as any, config: { defaultTz: 'Europe/Zurich' }, sender }, fire), 0);
    await ctx.call('DELETE', `/api/trips/${t2}/archive`, admin);
    assert.equal(await runReminderTick({ db: db as any, config: { defaultTz: 'Europe/Zurich' }, sender }, fire), 1);
  });
});

describe('automatic archive after the trip', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let past = '';
  let lastDay = '';
  let future = '';
  let undated = '';
  const now = Date.parse('2026-12-17T10:00:00Z');

  before(async () => {
    ctx = await setup();
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    past = (await ctx.call('POST', '/api/trips', admin, { title: 'Herbst', startDate: '2026-11-01', endDate: '2026-11-05' })).body.trip.id;
    lastDay = (await ctx.call('POST', '/api/trips', admin, { title: 'Bis heute', startDate: '2026-12-10', endDate: '2026-12-17' })).body.trip.id;
    future = (await ctx.call('POST', '/api/trips', admin, { title: 'Sommer', startDate: '2030-07-01', endDate: '2030-07-10' })).body.trip.id;
    undated = (await ctx.call('POST', '/api/trips', admin, { title: 'Irgendwann' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${past}/members/${annaId}`, admin, { role: 'viewer' });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  const archived = async (token: string) => (await ctx.call('GET', '/api/trips', token)).body.filter((t: any) => t.archived).map((t: any) => t.title).sort();

  test('the setting is on by default and can be switched off per person', async () => {
    assert.equal((await ctx.call('GET', '/api/me/settings', admin)).body.autoArchive, true);
    const off = await ctx.call('PATCH', '/api/me/settings', anna, { autoArchive: false });
    assert.equal(off.body.autoArchive, false);
    assert.equal(off.body.notifications.enabled, false, 'andere Einstellungen bleiben');
  });

  test('only trips whose last day is before today, and only for members with the setting on', async () => {
    assert.equal(runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, now), 1);
    assert.deepEqual(await archived(admin), ['Herbst'], 'nicht am letzten Tag, nicht kommend, nicht ohne Datum');
    assert.deepEqual(await archived(anna), [], 'Anna hat es ausgeschaltet');
    assert.equal(runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, now), 0, 'nur einmal');
    // The day after the last day.
    assert.equal(runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, Date.parse('2026-12-18T00:30:00Z')), 1);
    assert.deepEqual(await archived(admin), ['Bis heute', 'Herbst']);
    void future;
    void undated;
  });

  test('a trip brought back stays out of the archive', async () => {
    assert.equal((await ctx.call('DELETE', `/api/trips/${past}/archive`, admin)).status, 200);
    runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, Date.parse('2026-12-20T10:00:00Z'));
    assert.ok(!(await archived(admin)).includes('Herbst'), 'Zurückholen gilt');
  });

  test('a past trip archived by hand and brought back is not archived again', async () => {
    const spring = (await ctx.call('POST', '/api/trips', admin, { title: 'Frühling', startDate: '2026-04-01', endDate: '2026-04-05' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${spring}/archive`, admin);
    await ctx.call('DELETE', `/api/trips/${spring}/archive`, admin);
    runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, Date.parse('2026-12-20T10:00:00Z'));
    assert.ok(!(await archived(admin)).includes('Frühling'));
  });

  test('bringing back a trip archived by hand before it was over does not block the automatic archive later', async () => {
    await ctx.call('PUT', `/api/trips/${future}/archive`, admin);
    await ctx.call('DELETE', `/api/trips/${future}/archive`, admin);
    assert.equal(runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, Date.parse('2030-07-11T10:00:00Z')) >= 1, true);
    assert.ok((await archived(admin)).includes('Sommer'));
  });

  test('anna switches it on again: her past trip goes to her archive', async () => {
    await ctx.call('PATCH', '/api/me/settings', anna, { autoArchive: true });
    runAutoArchiveTick({ db: db as any, defaultTz: 'Europe/Zurich' }, now);
    assert.deepEqual(await archived(anna), ['Herbst']);
  });
});
