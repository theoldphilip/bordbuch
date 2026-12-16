import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup, upload } from './helpers.ts';
import { checkBackup, clearProblems, crc32, recordProblem, runBackupCheck, runExpiryTick } from '../src/ops.ts';
import { toInstant } from '../src/timeline.ts';
import type { PushMessage, PushSender } from '../src/push.ts';

/** Minimal ZIP reader for the test: names and contents of stored entries via the central directory. */
function readZip(buf: Buffer): Map<string, Buffer> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(off + 26);
    const data = buf.subarray(off + 30 + localNameLen, off + 30 + localNameLen + size);
    assert.equal(crc32(data), crc, `CRC ${name}`);
    out.set(name, data);
    p += 46 + nameLen;
  }
  return out;
}

describe('operation (1.0)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  const sent: PushMessage[] = [];
  const sender: PushSender = { publicKey: 'K', async send(_t, m) { sent.push(m); return { ok: true }; } };

  before(async () => {
    ctx = await setup({ pushSender: sender });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' });
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom / Neapel', startDate: '2027-05-08', endDate: '2027-05-12' })).body.trip.id;
    await upload(ctx.app, admin, `/api/trips/${tripId}/attachments`, 'Bestätigung.pdf', 'application/pdf', '%PDF-1.4 hallo');
    await upload(ctx.app, admin, `/api/trips/${tripId}/attachments`, 'Bestätigung.pdf', 'application/pdf', '%PDF-1.4 zweite');
    await ctx.call('POST', '/api/push/subscribe', admin, { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  test('status: admin only, with version, storage, expiries and recent problems', async () => {
    assert.equal((await ctx.call('GET', '/api/admin/status', anna)).status, 403);
    clearProblems();
    recordProblem('warn', 'Erinnerungen fehlgeschlagen:\n  Zeitüberschreitung');
    const s = (await ctx.call('GET', '/api/admin/status', admin)).body;
    assert.equal(s.counts.trips, 1);
    assert.equal(s.counts.documents, 2);
    assert.ok(s.storage.uploads.files === 2 && s.storage.database > 0);
    assert.deepEqual(s.expiries.map((e: any) => [e.kind, e.date]), [['certificate', null], ['appProfile', '2027-11-01']]);
    assert.deepEqual(s.mail, { configured: false, lastPoll: null, lastError: null });
    assert.equal(s.problems[0].message, 'Erinnerungen fehlgeschlagen: Zeitüberschreitung');
    const r = await ctx.call('PUT', '/api/admin/expiries', admin, { appProfile: '2028-03-01' });
    assert.equal(r.body.expiries[1].date, '2028-03-01');
  });

  test('expiry messages to admins at 60, 14 and 1 day, once each, from 09:00', async () => {
    await ctx.call('PUT', '/api/admin/expiries', admin, { appProfile: '2027-11-01' });
    const tick = (local: string) => runExpiryTick({ db: db as any, dataDir: ctx.dataDir, defaultTz: 'Europe/Zurich', senders: { sender, apns: null } }, toInstant(local, 'Europe/Zurich'));
    sent.length = 0;
    assert.equal(await tick('2027-08-01T10:00'), 0, '92 Tage vorher: nichts');
    assert.equal(await tick('2027-09-02T08:00'), 0, 'vor 9 Uhr nichts');
    assert.equal(await tick('2027-09-02T09:05'), 1);
    assert.match(sent[0]!.title, /Signatur der iPhone-App \(Ad-hoc-Profil\) läuft in 60 Tagen ab/);
    assert.equal(await tick('2027-09-03T09:05'), 0, 'nur einmal je Stufe');
    assert.equal(await tick('2027-10-18T09:05'), 1, '14 Tage');
    assert.equal(await tick('2027-10-31T09:05'), 1, 'morgen');
    assert.match(sent.at(-1)!.title, /läuft morgen ab/);
  });

  test('backup check: a good copy passes, a broken file is reported to the admins', async () => {
    const dir = path.join(ctx.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    db.exec(`VACUUM INTO '${path.join(dir, 'bordbuch-2027-01-01.db')}'`);
    const good = checkBackup(path.join(dir, 'bordbuch-2027-01-01.db'));
    assert.deepEqual([good.ok, good.trips], [true, 1]);
    fs.writeFileSync(path.join(dir, 'bordbuch-2027-01-02.db'), 'kein sqlite');
    sent.length = 0;
    const c = await runBackupCheck({ db: db as any, dataDir: ctx.dataDir, senders: { sender, apns: null } });
    assert.equal(c!.ok, false);
    assert.equal(c!.file, 'bordbuch-2027-01-02.db');
    assert.equal(sent[0]!.title, '💾 Backup fehlerhaft');
    const s = (await ctx.call('GET', '/api/admin/status', admin)).body;
    assert.equal(s.backup.check.ok, false);
    fs.rmSync(path.join(dir, 'bordbuch-2027-01-02.db'));
  });

  test('export: ZIP with JSON, printable review and every document, names kept apart', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/export', headers: { authorization: `Bearer ${admin}` } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'application/zip');
    const zip = readZip(res.rawPayload);
    const names = [...zip.keys()];
    assert.ok(names.includes('reisen.json') && names.includes('LIESMICH.txt'));
    assert.ok(names.includes('2027-05-08 Rom _ Neapel/reise.json'), names.join(', '));
    assert.ok(names.includes('2027-05-08 Rom _ Neapel/rueckblick.html'));
    const docs = names.filter((n) => n.includes('/dokumente/')).sort();
    assert.deepEqual(docs, ['2027-05-08 Rom _ Neapel/dokumente/Bestätigung.pdf', '2027-05-08 Rom _ Neapel/dokumente/_Bestätigung.pdf']);
    assert.deepEqual(docs.map((d) => zip.get(d)!.toString()).sort(), ['%PDF-1.4 hallo', '%PDF-1.4 zweite']);
    assert.equal(JSON.parse(zip.get('reisen.json')!.toString()).trips[0].trip.title, 'Rom / Neapel');
    const annaZip = readZip((await ctx.app.inject({ method: 'GET', url: '/api/export', headers: { authorization: `Bearer ${anna}` } })).rawPayload);
    assert.equal(JSON.parse(annaZip.get('reisen.json')!.toString()).trips.length, 0, 'nur eigene Reisen');
  });
});
