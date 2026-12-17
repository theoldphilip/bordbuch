import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup } from './helpers.ts';
import { ExtractionError, type Extractor } from '../src/ai/types.ts';
import type { AiResult } from '../src/ai/schema.ts';
import type { ApnsSender } from '../src/apns.ts';
import type { PushMessage } from '../src/push.ts';
import type { MailConfig, MailSource, RawMail } from '../src/mailin.ts';
import { parseMail } from '../src/mailin.ts';

/** A booking for the given dates; the date and kind come from the mail text ("HOTEL 2027-05-08" or "SCHIFF 2027-05-08"). */
function resultFor(text: string): AiResult {
  const date = /(?:HOTEL|SCHIFF) (\d{4}-\d{2}-\d{2})/.exec(text)?.[1] ?? '2027-05-08';
  const ship = /SCHIFF/.test(text);
  return {
    suggestedTripTitle: ship ? 'Mittelmeer-Kreuzfahrt' : 'Rom',
    documentKind: ship ? 'Kreuzfahrtbuchung' : 'Hotelbuchung',
    summary: ship ? 'Kreuzfahrt' : 'Hotel',
    warnings: [],
    cruise: ship
      ? { shipName: 'MSC Fantasia', cruiseLine: null, cabin: null, bookingRef: null, cost: null, currency: null, notes: null, infos: [], days: [{ date, kind: 'embarkation', portName: 'Genua', country: 'IT', timezone: 'Europe/Rome', arrival: null, departure: '17:00', allAboard: null, tender: false, notes: null, infos: [] }] }
      : null,
    items: ship
      ? []
      : [{
          type: 'hotel', title: 'Hotel Artemide', startLocal: `${date}T14:00`, startTz: 'Europe/Rome', endLocal: null, endTz: null,
          location: null, confirmation: null, provider: null, cost: null, currency: null, notes: null, cruiseDayId: null,
          details: [], infos: [], confidence: 'high',
        }],
  };
}

/** A raw MIME mail with optional PDF attachment. */
function mime({ from, subject, body, pdf, html }: { from: string; subject: string; body?: string; pdf?: boolean; html?: string }): Buffer {
  const b = 'BOUNDARY42';
  const parts = [
    html ? `--${b}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}\r\n` : `--${b}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`,
    pdf ? `--${b}\r\nContent-Type: application/pdf; name="buchung.pdf"\r\nContent-Disposition: attachment; filename="buchung.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from('%PDF-1.4 test').toString('base64')}\r\n` : '',
    `--${b}--\r\n`,
  ];
  return Buffer.from(`From: ${from}\r\nTo: reisen@example.org\r\nSubject: ${subject}\r\nDate: Tue, 15 Dec 2026 10:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${b}"\r\n\r\n${parts.join('')}`);
}

describe('mail inbox', { timeout: 90_000 }, () => {
  // Fake mailbox: unread mails, and what the server did with them.
  const box: RawMail[] = [];
  const doneUids: number[] = [];
  const skipped: number[] = [];
  let uid = 0;
  let connectError: string | null = null;
  const configsSeen: MailConfig[] = [];
  const mailFactory = async (c: MailConfig): Promise<MailSource> => {
    configsSeen.push(c);
    if (connectError) throw new Error(connectError);
    return {
      async fetchUnread(limit) {
        return box.splice(0, limit);
      },
      async done(u) {
        doneUids.push(u);
      },
      async skip(u) {
        skipped.push(u);
      },
      async close() {},
    };
  };
  const deliver = (m: Parameters<typeof mime>[0]) => box.push({ uid: ++uid, source: mime(m) });

  const extractor: Extractor = {
    model: 'fake-model',
    async extract({ files, context }) {
      assert.equal(context.cruiseDays.length, 0, 'ohne Reise: keine Seetage im Kontext');
      const text = files[0]!.data.toString('utf8');
      if (text.includes('KAPUTT')) throw new ExtractionError('Test: nicht lesbar');
      return resultFor(text);
    },
    async check() {},
  };
  const sent: PushMessage[] = [];
  const apns: ApnsSender = { async send(_t, message) { sent.push(message); return { ok: true }; } };

  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  let julia = '';
  let romId = '';
  const config = { host: 'imap.example.org', port: 993, secure: true, user: 'reisen@example.org', password: 'pw-geheim', folder: 'INBOX' };

  before(async () => {
    ctx = await setup({ extractor, apnsSender: apns, mailFactory });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/users', admin, { username: 'julia', displayName: 'Julia', password: 'geheim123', role: 'member' });
    julia = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'julia', password: 'geheim123' })).body.token;
    romId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom', kind: 'city', startDate: '2027-05-07', endDate: '2027-05-12' })).body.trip.id;
    await ctx.call('POST', '/api/push/apns', admin, { token: 'ab'.repeat(32), deviceName: 'iPhone-App' });
    await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { enabled: true } });
  });
  after(async () => ctx.cleanup());

  const poll = () => ctx.app.inject({ method: 'POST', url: '/api/mail/poll', headers: { authorization: `Bearer ${admin}` } });
  const trip = async (id: string, token = admin) => (await ctx.call('GET', `/api/trips/${id}`, token)).body;

  test('own sender addresses: checked, normalized and unique across accounts', async () => {
    assert.equal(julia.length > 0, true);
    assert.equal((await ctx.call('PATCH', '/api/me/settings', admin, { mailAddresses: ['kein-mail'] })).status, 400);
    const ok = await ctx.call('PATCH', '/api/me/settings', admin, { mailAddresses: [' Philip@Example.COM '] });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.mailAddresses, ['philip@example.com']);
    const taken = await ctx.call('PATCH', '/api/me/settings', julia, { mailAddresses: ['philip@example.com'] });
    assert.equal(taken.status, 409);
    assert.equal((await ctx.call('PATCH', '/api/me/settings', julia, { mailAddresses: ['julia@example.com'] })).status, 200);
    // Other settings stay when only the addresses change.
    assert.equal((await ctx.call('GET', '/api/me/settings', admin)).body.notifications.enabled, true);
  });

  test('mailbox settings: admin only, tested before saving, password never returned', async () => {
    assert.deepEqual((await ctx.call('GET', '/api/mail/info', julia)).body, { enabled: false, address: null });
    assert.equal((await ctx.call('PUT', '/api/mail/config', julia, config)).status, 403);
    connectError = 'Login fehlgeschlagen';
    const bad = await ctx.call('PUT', '/api/mail/config', admin, config);
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Login fehlgeschlagen/);
    assert.equal((await ctx.call('GET', '/api/mail/config', admin)).body.enabled, false, 'nicht gespeichert');
    connectError = null;
    const ok = await ctx.call('PUT', '/api/mail/config', admin, config);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.enabled, true);
    assert.equal(ok.body.hasPassword, true);
    assert.ok(!JSON.stringify(ok.body).includes('pw-geheim'), 'Passwort nicht in der Antwort');
    assert.deepEqual((await ctx.call('GET', '/api/mail/info', julia)).body, { enabled: true, address: 'reisen@example.org' });
    // Saving again without password keeps the stored one.
    configsSeen.length = 0;
    assert.equal((await ctx.call('PUT', '/api/mail/config', admin, { ...config, password: undefined, folder: 'Buchungen' })).status, 200);
    assert.equal(configsSeen[0]!.password, 'pw-geheim');
    assert.equal(configsSeen[0]!.folder, 'Buchungen');
  });

  test('unknown senders are left alone: marked read, nothing stored, no notification', async () => {
    sent.length = 0;
    deliver({ from: 'Spam <werbung@example.net>', subject: 'Gewinnspiel', body: 'HOTEL 2027-05-08' });
    const before = fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length;
    const res = await poll();
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().status.lastResult, { read: 0, unknownSender: 1, assigned: 0, inbox: 0 });
    assert.deepEqual(skipped, [uid]);
    assert.ok(!doneUids.includes(uid));
    assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length, before, 'keine Dateien gespeichert');
    assert.equal(sent.length, 0);
  });

  test('a booking that fits exactly one trip goes there, mail text leads, PDF is grouped', async () => {
    sent.length = 0;
    deliver({ from: 'Philip <philip@example.com>', subject: 'Fwd: Ihre Buchung Hotel Artemide', body: 'HOTEL 2027-05-08 Bestätigung', pdf: true });
    const res = (await poll()).json();
    assert.deepEqual(res.status.lastResult, { read: 1, unknownSender: 0, assigned: 1, inbox: 0 });
    assert.ok(doneUids.includes(uid), 'als erledigt markiert');
    const t = await trip(romId);
    const lead = t.attachments.find((a: any) => a.filename.endsWith('.txt'));
    const pdf = t.attachments.find((a: any) => a.filename === 'buchung.pdf');
    assert.ok(lead && pdf);
    assert.equal(lead.analysisStatus, 'done');
    assert.equal(pdf.analysisStatus, 'grouped');
    assert.match(fs.readFileSync(path.join(ctx.dataDir, 'uploads', lead.id), 'utf8'), /Betreff: Fwd: Ihre Buchung Hotel Artemide/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.title, '📧 Buchungsmail gelesen: Rom');
    assert.equal(sent[0]!.documentId, lead.id);
    assert.equal(sent[0]!.url, `/trips/${romId}`);
    assert.deepEqual((await ctx.call('GET', '/api/mail/inbox', admin)).body, [], 'nichts im Posteingang');
    // The proposals can be reviewed like any analysed document.
    const doc = await ctx.call('GET', `/api/attachments/${lead.id}/analysis`, admin);
    assert.equal(doc.status, 200);
  });

  test('no fitting trip: waits in the inbox of the sender only; a new trip can be made from it', async () => {
    await ctx.call('POST', '/api/trips', julia, { title: 'Paris', kind: 'city', startDate: '2027-09-01', endDate: '2027-09-05' });
    sent.length = 0;
    deliver({ from: 'julia@example.com', subject: 'Kreuzfahrt Bestätigung', body: 'SCHIFF 2028-03-01' });
    const res = (await poll()).json();
    assert.equal(res.status.lastResult.inbox, 1);
    assert.deepEqual((await ctx.call('GET', '/api/mail/inbox', admin)).body, [], 'nicht bei Philip');
    const inbox = (await ctx.call('GET', '/api/mail/inbox', julia)).body;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].subject, 'Kreuzfahrt Bestätigung');
    assert.equal(inbox[0].status, 'analyzed', inbox[0].error);
    assert.deepEqual(inbox[0].candidates, []);
    assert.equal(inbox[0].suggestedTripTitle, 'Mittelmeer-Kreuzfahrt');
    assert.equal(sent.length, 0, 'Julia hat keine Geräte/Mitteilungen');

    assert.equal((await ctx.call('POST', `/api/mail/inbox/${inbox[0].id}/new-trip`, admin, {})).status, 404, 'fremde Mail');
    const created = await ctx.call('POST', `/api/mail/inbox/${inbox[0].id}/new-trip`, julia, {});
    assert.equal(created.status, 201);
    const t = await trip(created.body.tripId, julia);
    assert.equal(t.trip.title, 'Mittelmeer-Kreuzfahrt');
    assert.equal(t.trip.kind, 'cruise');
    assert.equal(t.attachments[0].id, created.body.documentId);
    assert.equal(t.attachments[0].analysisStatus, 'done');
    assert.deepEqual((await ctx.call('GET', '/api/mail/inbox', julia)).body, []);
  });

  test('several fitting trips: inbox with candidates, then assigned by hand (editor rights needed)', async () => {
    const second = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom zweiter Versuch', kind: 'city', startDate: '2027-05-09', endDate: '2027-05-11' })).body.trip.id;
    sent.length = 0;
    deliver({ from: 'philip@example.com', subject: 'Hotel', body: 'HOTEL 2027-05-10' });
    await poll();
    const inbox = (await ctx.call('GET', '/api/mail/inbox', admin)).body;
    assert.equal(inbox.length, 1);
    assert.deepEqual(inbox[0].candidates.map((c: any) => c.id).sort(), [romId, second].sort());
    assert.equal(sent[0]!.title, '📥 Buchungsmail im Posteingang');
    assert.match(sent[0]!.body, /mehreren Reisen/);
    // Julia cannot put her mail into a trip she is not a member of, nor take Philip's mail.
    assert.equal((await ctx.call('POST', `/api/mail/inbox/${inbox[0].id}/assign`, julia, { tripId: second })).status, 404);
    const ok = await ctx.call('POST', `/api/mail/inbox/${inbox[0].id}/assign`, admin, { tripId: second });
    assert.equal(ok.status, 200);
    assert.ok((await trip(second)).attachments.some((a: any) => a.id === ok.body.documentId));
    assert.equal((await ctx.call('POST', `/api/mail/inbox/${inbox[0].id}/assign`, admin, { tripId: romId })).status, 404, 'nur einmal');
    await ctx.call('DELETE', `/api/trips/${second}`, admin);
  });

  test('a mail the AI cannot read waits in the inbox and can be deleted with its files', async () => {
    deliver({ from: 'philip@example.com', subject: 'Unlesbar', body: 'KAPUTT', pdf: true });
    await poll();
    const inbox = (await ctx.call('GET', '/api/mail/inbox', admin)).body;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].status, 'failed');
    assert.match(inbox[0].error, /nicht lesbar/);
    assert.deepEqual(inbox[0].files, ['Unlesbar.txt', 'buchung.pdf']);
    const before = fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length;
    assert.equal((await ctx.call('DELETE', `/api/mail/inbox/${inbox[0].id}`, julia)).status, 404);
    assert.equal((await ctx.call('DELETE', `/api/mail/inbox/${inbox[0].id}`, admin)).status, 204);
    assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length, before - 2);
    assert.deepEqual((await ctx.call('GET', '/api/mail/inbox', admin)).body, []);
  });

  test('dates match with two days of tolerance, not more', async () => {
    const paris = (await ctx.call('GET', '/api/trips', julia)).body.find((t: any) => t.title === 'Paris').id;
    deliver({ from: 'julia@example.com', subject: 'Nachher', body: 'HOTEL 2027-09-08' });
    deliver({ from: 'julia@example.com', subject: 'Knapp', body: 'HOTEL 2027-09-07' });
    assert.deepEqual((await poll()).json().status.lastResult, { read: 2, unknownSender: 0, assigned: 1, inbox: 1 });
    assert.ok((await trip(paris, julia)).attachments.some((a: any) => a.filename === 'Knapp.txt'));
    const inbox = (await ctx.call('GET', '/api/mail/inbox', julia)).body;
    assert.deepEqual(inbox.map((m: any) => m.subject), ['Nachher']);
    await ctx.call('DELETE', `/api/mail/inbox/${inbox[0].id}`, julia);
  });

  test('a mailbox error is shown in the status and does not break anything', async () => {
    connectError = 'Verbindung abgelehnt';
    const res = await poll();
    assert.equal(res.statusCode, 200);
    assert.match(res.json().status.lastError, /Verbindung abgelehnt/);
    connectError = null;
    deliver({ from: 'philip@example.com', subject: 'Später', body: 'HOTEL 2027-05-08' });
    const again = (await poll()).json();
    assert.equal(again.status.lastError, null);
    assert.equal(again.status.lastResult.assigned, 1);
  });

  test('removing the mailbox settings turns the feature off', async () => {
    assert.equal((await ctx.call('PUT', '/api/mail/config', admin, null)).status, 200);
    assert.equal((await ctx.call('GET', '/api/mail/info', julia)).body.enabled, false);
    assert.equal((await poll()).statusCode, 409);
  });
});

describe('mail inbox without AI', { timeout: 120_000 }, () => {
  test('mails are stored in the inbox unread by the AI', async () => {
    const box: RawMail[] = [{ uid: 1, source: mime({ from: 'philip@example.com', subject: 'Buchung', body: 'HOTEL 2027-05-08' }) }];
    const ctx = await setup({ extractor: null, mailFactory: async () => ({ fetchUnread: async () => box.splice(0), done: async () => {}, skip: async () => {}, close: async () => {} }) });
    try {
      const admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      await ctx.call('PATCH', '/api/me/settings', admin, { mailAddresses: ['philip@example.com'] });
      await ctx.call('POST', '/api/trips', admin, { title: 'Rom', startDate: '2027-05-07', endDate: '2027-05-12' });
      await ctx.call('PUT', '/api/mail/config', admin, { host: 'imap.example.org', user: 'reisen@example.org', password: 'x' });
      await ctx.call('POST', '/api/mail/poll', admin);
      const inbox = (await ctx.call('GET', '/api/mail/inbox', admin)).body;
      assert.equal(inbox.length, 1);
      assert.equal(inbox[0].status, 'stored');
      assert.equal(inbox[0].proposals, 0);
    } finally {
      await ctx.cleanup();
    }
  });
});

describe('mail parsing', () => {
  test('HTML-only mails become readable text, sender addresses are lower case', async () => {
    const m = await parseMail(mime({ from: 'Philip <Philip@Example.com>', subject: 'Test', html: '<html><style>p{color:red}</style><body><p>Abfahrt&nbsp;17:00</p><p>Kabine 8123</p></body></html>' }));
    assert.deepEqual(m.from, ['philip@example.com']);
    assert.match(m.text, /Abfahrt 17:00\s*\n\s*Kabine 8123/);
    assert.ok(!m.text.includes('color:red'), 'kein CSS im Text');
    assert.ok(!m.text.includes('<p>'));
  });
});

describe('documents shared without a trip (iPhone share sheet, "automatically")', { timeout: 90_000 }, () => {
  const waiting: (() => void)[] = [];
  let hold = false;
  const extractor: Extractor = {
    model: 'fake-model',
    async extract({ files }) {
      if (hold) await new Promise<void>((r) => waiting.push(r));
      const text = files.map((f) => f.data.toString('utf8')).join(' ');
      if (text.includes('KAPUTT')) throw new ExtractionError('Test: nicht lesbar');
      return resultFor(text);
    },
    async check() {},
  };
  const sent: PushMessage[] = [];
  const apns: ApnsSender = { async send(_t, message) { sent.push(message); return { ok: true }; } };
  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  let romId = '';

  before(async () => {
    ctx = await setup({ extractor, apnsSender: apns });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    romId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom', kind: 'city', startDate: '2027-05-07', endDate: '2027-05-12' })).body.trip.id;
    await ctx.call('POST', '/api/push/apns', admin, { token: 'ab'.repeat(32), deviceName: 'iPhone-App' });
    await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { enabled: true } });
  });
  after(async () => ctx.cleanup());

  /** Multipart with several "file" parts and an optional "text" field. */
  const share = async (parts: { filename: string; mime: string; content: string }[], text?: string, query = '') => {
    const b = '----share-test';
    const chunks = [
      ...(text !== undefined ? [`--${b}\r\nContent-Disposition: form-data; name="text"\r\n\r\n${text}\r\n`] : []),
      ...parts.map((p) => `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${p.filename}"\r\nContent-Type: ${p.mime}\r\n\r\n${p.content}\r\n`),
      `--${b}--\r\n`,
    ];
    const res = await ctx.app.inject({ method: 'POST', url: `/api/mail/inbox${query}`, headers: { authorization: `Bearer ${admin}`, 'content-type': `multipart/form-data; boundary=${b}` }, payload: Buffer.from(chunks.join('')) });
    return { status: res.statusCode, body: res.json() as any };
  };
  const waitFor = async (cond: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 500 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(await cond(), 'Bedingung nicht erreicht');
  };

  test('several files go together into the one fitting trip', async () => {
    sent.length = 0;
    const r = await share([{ filename: 'seite1.png', mime: 'image/png', content: 'HOTEL 2027-05-08' }, { filename: 'seite2.png', mime: 'image/png', content: 'x' }]);
    assert.equal(r.status, 201);
    assert.equal(r.body.outcome, 'assigned');
    assert.equal(r.body.tripId, romId);
    const atts = (await ctx.call('GET', `/api/trips/${romId}`, admin)).body.attachments;
    const lead = atts.find((a: any) => a.id === r.body.documentId);
    assert.equal(lead.filename, 'seite1.png');
    assert.equal(lead.analysisStatus, 'done');
    assert.equal(atts.find((a: any) => a.filename === 'seite2.png').analysisStatus, 'grouped');
    assert.equal(sent[0]!.title, '📄 Dokument gelesen: Rom');
    assert.equal(sent[0]!.documentId, r.body.documentId);
  });

  test('in the background: 202 at once, "pending" in the inbox, then the inbox with source "share"', async () => {
    sent.length = 0;
    hold = true;
    const r = await share([], 'SCHIFF 2028-03-01 Buchung', '?background=1');
    assert.equal(r.status, 202);
    let inbox = (await ctx.call('GET', '/api/mail/inbox', admin)).body;
    assert.equal(inbox[0].status, 'pending');
    assert.equal((await ctx.call('DELETE', `/api/mail/inbox/${r.body.id}`, admin)).status, 409, 'nicht während des Lesens');
    await waitFor(() => waiting.length > 0);
    hold = false;
    waiting.shift()!();
    await waitFor(() => sent.length === 1);
    inbox = (await ctx.call('GET', '/api/mail/inbox', admin)).body;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].source, 'share');
    assert.equal(inbox[0].status, 'analyzed');
    assert.deepEqual(inbox[0].files, ['Geteilter Text.txt']);
    assert.equal(inbox[0].subject, 'SCHIFF 2028-03-01 Buchung');
    assert.equal(sent[0]!.title, '📥 Dokument im Posteingang');
    await ctx.call('DELETE', `/api/mail/inbox/${inbox[0].id}`, admin);
  });

  test('wrong input is refused and leaves no files behind', async () => {
    const before = fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length;
    assert.equal((await share([])).status, 400);
    const bad = await share([{ filename: 'hotel.pdf', mime: 'application/pdf', content: 'x' }, { filename: 'programm.exe', mime: 'application/octet-stream', content: 'x' }]);
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /programm\.exe/);
    const many = await share(Array.from({ length: 11 }, (_, n) => ({ filename: `s${n}.png`, mime: 'image/png', content: 'x' })));
    assert.equal(many.status, 413);
    const big = await share([{ filename: 'gross.pdf', mime: 'application/pdf', content: 'x'.repeat(1024 * 1024 + 10) }]);
    assert.equal(big.status, 413);
    assert.equal(fs.readdirSync(path.join(ctx.dataDir, 'uploads')).length, before);
    assert.deepEqual((await ctx.call('GET', '/api/mail/inbox', admin)).body, []);
  });

  test('works without a mailbox and needs a login', async () => {
    assert.equal((await ctx.call('GET', '/api/mail/info', admin)).body.enabled, false);
    const res = await ctx.app.inject({ method: 'POST', url: '/api/mail/inbox', headers: { 'content-type': 'multipart/form-data; boundary=x' }, payload: '--x--\r\n' });
    assert.equal(res.statusCode, 401);
  });
});

describe('mail forwarded as attachment (.eml)', () => {
  test('the attached original counts: its sender, subject, text and PDF', async () => {
    const original = mime({ from: 'Reederei <buchung@reederei.example>', subject: 'Ihre Buchungsbestätigung', body: 'SCHIFF 2027-06-01 Kabine 8123', pdf: true });
    const b = 'OUTER7';
    const outer = Buffer.from(
      `From: Philip <philip@example.com>\r\nTo: reisen@example.org\r\nSubject: Fwd: Ihre Buchungsbestätigung\r\nDate: Wed, 16 Dec 2026 10:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${b}"\r\n\r\n` +
        `--${b}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSiehe Anhang.\r\n` +
        `--${b}\r\nContent-Type: message/rfc822; name="Buchung.eml"\r\nContent-Disposition: attachment; filename="Buchung.eml"\r\n\r\n${original.toString()}\r\n--${b}--\r\n`,
    );
    const m = await parseMail(outer);
    assert.deepEqual(m.from, ['philip@example.com'], 'Absender bleibt der Weiterleitende');
    assert.match(m.text, /Siehe Anhang\./);
    assert.match(m.text, /----- Weitergeleitete Nachricht -----\nVon: .*buchung@reederei\.example/);
    assert.match(m.text, /Betreff: Ihre Buchungsbestätigung/);
    assert.match(m.text, /SCHIFF 2027-06-01 Kabine 8123/);
    assert.deepEqual(m.attachments.map((a) => a.filename), ['buchung.pdf'], 'PDF aus der Originalmail, keine .eml-Datei');
    assert.equal(m.attachments[0]!.data.toString(), '%PDF-1.4 test');
  });

  test('a mail forwarded inline keeps working as before', async () => {
    const m = await parseMail(mime({ from: 'philip@example.com', subject: 'WG: Buchung', body: '-------- Weitergeleitete Nachricht --------\nVon: buchung@reederei.example\nSCHIFF 2027-06-01', pdf: true }));
    assert.match(m.text, /SCHIFF 2027-06-01/);
    assert.deepEqual(m.attachments.map((a) => a.filename), ['buchung.pdf']);
  });
});
