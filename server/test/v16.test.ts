/** 1.6.0: currency conversion, receipts, automatic review, external backup copy, entry requirements, content search. */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setup, upload } from './helpers.ts';
import type { Extractor } from '../src/ai/types.ts';
import { contextText, RECEIPT_HINT } from '../src/ai/anthropic.ts';
import { computeCosts } from '../src/costs.ts';
import { convert, convertCosts, parseEcb, type FxRates } from '../src/fx.ts';

const ECB = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope><Cube><Cube time='2026-12-18'>
<Cube currency='USD' rate='1.0500'/><Cube currency='CHF' rate='0.9400'/><Cube currency='GBP' rate='0.8300'/>
</Cube></Cube></gesmes:Envelope>`;

describe('currency conversion (ECB)', () => {
  const fx: FxRates = { fetchedAt: '2026-12-18T16:00:00Z', ...parseEcb(ECB)! };

  test('reads the ECB file; converts over EUR', () => {
    assert.equal(fx.date, '2026-12-18');
    assert.deepEqual(fx.rates, { EUR: 1, USD: 1.05, CHF: 0.94, GBP: 0.83 });
    assert.equal(convert(100, 'EUR', 'CHF', fx.rates), 94);
    assert.equal(Math.round(convert(105, 'USD', 'CHF', fx.rates)! * 100) / 100, 94);
    assert.equal(convert(10, 'AED', 'CHF', fx.rates), null);
    assert.equal(parseEcb('<html>Fehler</html>'), null);
  });

  test('sum of all currencies in the own currency; unknown currencies are named, not guessed', () => {
    const base = { tripId: 't', startTz: null, endLocal: null, endTz: null, location: null, confirmation: null, provider: null, paidAmount: null, dueDate: null, notes: null, cruiseDayId: null, details: {}, infos: [], createdAt: '', updatedAt: '' };
    const costs = computeCosts(
      [
        { ...base, id: 'a', type: 'hotel', title: 'Hotel', startLocal: '2027-05-01', cost: 200, currency: 'EUR', paymentStatus: 'paid' },
        { ...base, id: 'b', type: 'expense', title: 'Taxi', startLocal: '2027-05-02', cost: 52.5, currency: 'USD', paymentStatus: 'paid' },
        { ...base, id: 'c', type: 'restaurant', title: 'Souk', startLocal: '2027-05-03', cost: 80, currency: 'AED', paymentStatus: null },
        { ...base, id: 'd', type: 'flight', title: 'Flug', startLocal: '2027-05-01', cost: 300, currency: 'CHF', paymentStatus: null },
      ] as any,
      [],
    );
    const c = convertCosts(costs, 'CHF', fx)!;
    assert.equal(c.currency, 'CHF');
    assert.equal(c.total, 300 + 188 + 47, 'CHF 300 + EUR 200 + USD 52.50');
    assert.equal(c.paid, 188 + 47);
    assert.equal(c.open, 300);
    assert.deepEqual(c.missing, ['AED']);
    assert.equal(c.rateDate, '2026-12-18');
    assert.equal(costs.entries.find((e) => e.id === 'b')!.kind, 'expense', 'Ausgabe ist eine eigene Art');
    // Only one currency, and it is the own one: nothing to convert.
    assert.equal(convertCosts(computeCosts([{ ...base, id: 'x', type: 'hotel', title: 'H', startLocal: '2027-05-01', cost: 1, currency: 'CHF', paymentStatus: null }] as any, []), 'CHF', fx), null);
  });

  describe('API', () => {
    let ctx: Awaited<ReturnType<typeof setup>>;
    let token = '';
    let tripId = '';
    let fetches = 0;
    let fail = false;
    const fxFetch = (async () => {
      fetches++;
      if (fail) throw new Error('offline');
      return new Response(ECB, { status: 200 });
    }) as unknown as typeof fetch;

    before(async () => {
      ctx = await setup({ fxFetch });
      token = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      tripId = (await ctx.call('POST', '/api/trips', token, { title: 'Dubai', kind: 'city' })).body.trip.id;
      await ctx.call('POST', `/api/trips/${tripId}/items`, token, { type: 'hotel', title: 'Hotel', startLocal: '2027-02-01', cost: 500, currency: 'EUR', paymentStatus: 'paid' });
      await ctx.call('POST', `/api/trips/${tripId}/items`, token, { type: 'expense', title: 'Taxi', startLocal: '2027-02-02T10:15', cost: 21, currency: 'USD', paymentStatus: 'paid' });
    });
    after(() => ctx.cleanup());

    test('without own currency nothing is converted and nothing fetched', async () => {
      const r = await ctx.call('GET', `/api/trips/${tripId}/costs`, token);
      assert.equal(r.status, 200);
      assert.equal(r.body.converted, null);
      assert.equal(fetches, 0);
    });

    test('own currency in the settings: approximate total, rates fetched once and cached', async () => {
      assert.equal((await ctx.call('PATCH', '/api/me/settings', token, { homeCurrency: 'franken' })).status, 400);
      const s = await ctx.call('PATCH', '/api/me/settings', token, { homeCurrency: 'chf', nationality: 'Schweiz' });
      assert.equal(s.status, 200);
      assert.equal(s.body.homeCurrency, 'CHF');
      assert.equal(s.body.nationality, 'Schweiz');
      const r = await ctx.call('GET', `/api/trips/${tripId}/costs`, token);
      assert.deepEqual(r.body.converted, { currency: 'CHF', total: 488.8, paid: 488.8, open: 0, rateDate: '2026-12-18', missing: [] });
      await ctx.call('GET', `/api/trips/${tripId}/costs`, token);
      assert.equal(fetches, 1, 'Kurse aus dem Zwischenspeicher');
      // Old cache and ECB offline: the old rates are used.
      const db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
      db.prepare("UPDATE meta SET value = json_set(value, '$.fetchedAt', '2020-01-01T00:00:00Z') WHERE key = 'fx_rates'").run();
      db.close();
      fail = true;
      const r2 = await ctx.call('GET', `/api/trips/${tripId}/costs`, token);
      assert.equal(fetches, 2);
      assert.equal(r2.body.converted.total, 488.8);
      // Back to no conversion.
      assert.equal((await ctx.call('PATCH', '/api/me/settings', token, { homeCurrency: null })).body.homeCurrency, null);
    });
  });
});

describe('receipt photo (Ausgabe per Foto)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let token = '';
  let tripId = '';
  const seen: boolean[] = [];
  const extractor: Extractor = {
    model: 'fake',
    async extract({ context }) {
      seen.push(!!context.receipt);
      return {
        suggestedTripTitle: null, documentKind: 'Kassenbeleg', summary: 'Taxi', cruise: null, warnings: [],
        items: [{ type: 'expense', title: 'Taxi Flughafen', startLocal: '2027-02-02T10:15', startTz: null, endLocal: null, endTz: null, location: null, confirmation: null, provider: 'Dubai Taxi', cost: 85, currency: 'AED', notes: null, cruiseDayId: null, details: [{ key: 'paymentStatus', value: 'paid' }], infos: [], confidence: 'high' }],
      } as any;
    },
    async check() {},
  };
  before(async () => {
    ctx = await setup({ extractor });
    token = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', token, { title: 'Dubai', kind: 'city' })).body.trip.id;
  });
  after(() => ctx.cleanup());

  test('?receipt=1 marks the upload, the AI gets the receipt hint, the proposal becomes a paid spending entry', async () => {
    assert.match(contextText({ files: [{ data: Buffer.from(''), mime: 'image/jpeg', filename: 'b.jpg' }], context: { today: '2027-02-02', defaultTz: 'Europe/Zurich', tripTitle: 'X', cruiseDays: [], receipt: true } }), /Kassenbeleg/);
    assert.doesNotMatch(contextText({ files: [{ data: Buffer.from(''), mime: 'image/jpeg', filename: 'b.jpg' }], context: { today: '2027-02-02', defaultTz: 'Europe/Zurich', tripTitle: 'X', cruiseDays: [] } }), /Kassenbeleg/);
    assert.ok(RECEIPT_HINT.includes('expense'));
    const plain = await upload(ctx.app, token, `/api/trips/${tripId}/documents`, 'buchung.jpg', 'image/jpeg', 'JPEGDATA');
    assert.equal(plain.body.attachment.purpose, null);
    const up = await upload(ctx.app, token, `/api/trips/${tripId}/documents?receipt=1`, 'beleg.jpg', 'image/jpeg', 'JPEGDATA');
    assert.equal(up.status, 201);
    assert.equal(up.body.attachment.purpose, 'receipt');
    assert.deepEqual(seen, [false, true]);
    // Nothing is written before "Übernehmen".
    assert.equal((await ctx.call('GET', `/api/trips/${tripId}`, token)).body.items.length, 0);
    const id = up.body.attachment.id;
    const a = (await ctx.call('GET', `/api/attachments/${id}/analysis`, token)).body;
    const applied = await ctx.call('POST', `/api/attachments/${id}/apply`, token, { items: [{ action: 'create', data: a.items[0].data }] });
    assert.equal(applied.status, 200, JSON.stringify(applied.body ?? a));
    const items = (await ctx.call('GET', `/api/trips/${tripId}`, token)).body.items;
    assert.deepEqual(items.map((i: any) => [i.type, i.title, i.cost, i.currency, i.paymentStatus]), [['expense', 'Taxi Flughafen', 85, 'AED', 'paid']]);
    const costs = (await ctx.call('GET', `/api/trips/${tripId}/costs`, token)).body;
    assert.equal(costs.currencies[0].groups[0].kind, 'expense');
    assert.equal(costs.missingPrice.length, 0);
  });
});

describe('automatic review before the trip', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let db: DatabaseSync;
  let admin = '';
  let anna = '';
  let tripId = '';
  const sent: { user: string; title: string; body: string }[] = [];
  let answer: { severity: 'error' | 'warning' | 'hint'; title: string }[] = [];
  let reviews = 0;
  const extractor: Extractor = {
    model: 'fake',
    async extract() {
      throw new Error('nicht gebraucht');
    },
    async review() {
      reviews++;
      return { summary: 'ok', findings: answer.map((f) => ({ ...f, text: 't', itemIds: [], dayIds: [], suggestion: null })) };
    },
    async check() {},
  };
  const sender = { publicKey: 'K', async send(sub: { endpoint: string }, m: { title: string; body: string }) { sent.push({ user: sub.endpoint, title: m.title, body: m.body }); return { ok: true }; } };

  before(async () => {
    ctx = await setup({ extractor, pushSender: sender as any });
    db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const annaId = (await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' })).body.id;
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom', kind: 'city' })).body.trip.id;
    await ctx.call('PUT', `/api/trips/${tripId}/members/${annaId}`, admin, { role: 'viewer' });
    await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'hotel', title: 'Hotel', startLocal: '2027-05-10T15:00', endLocal: '2027-05-12T10:00' });
    for (const [t, ep] of [[admin, 'https://web.push.apple.com/admin'], [anna, 'https://web.push.apple.com/anna']] as const) {
      await ctx.call('POST', '/api/push/subscribe', t, { endpoint: ep, keys: { p256dh: 'BPublicKeyOfTheBrowser0123456789', auth: 'AuthSecret1234' } });
      await ctx.call('PATCH', '/api/me/settings', t, { notifications: { enabled: true } });
    }
  });
  after(async () => {
    db.close();
    await ctx.cleanup();
  });

  const tick = async (iso: string) => {
    const { runAutoReviewTick } = await import('../src/routes/review.ts');
    const runs = runAutoReviewTick({ db: db as any, config: { defaultTz: 'Europe/Zurich' } as any, extractor, senders: { sender: sender as any, apns: null } }, Date.parse(iso));
    return (await Promise.all(runs)).reduce((a, b) => a + b, 0);
  };

  test('7 days before at 08:00 (Zurich): reviewed, owner hears about errors and warnings, viewers not', async () => {
    answer = [{ severity: 'error', title: 'Keine Anreise' }, { severity: 'hint', title: 'Restaurant reservieren' }];
    assert.equal(await tick('2027-05-03T05:00:00Z'), 0, 'zu früh');
    assert.equal(reviews, 0);
    assert.equal(await tick('2027-05-03T06:01:00Z'), 1);
    assert.equal(reviews, 1);
    assert.deepEqual(sent.map((s) => s.user), ['https://web.push.apple.com/admin']);
    assert.match(sent[0]!.title, /Rom: neuer Hinweis der KI-Prüfung/);
    assert.equal(sent[0]!.body, 'Keine Anreise');
    const stored = (await ctx.call('GET', `/api/trips/${tripId}/review`, admin)).body.review;
    assert.equal(stored.status, 'done');
    assert.equal(stored.auto, true);
    assert.equal(await tick('2027-05-03T06:03:00Z'), 0, 'einmal je Stufe');
    assert.equal(reviews, 1);
  });

  test('1 day before: only new findings are reported; the same finding again is quiet', async () => {
    answer = [{ severity: 'error', title: 'keine  Anreise!' }];
    assert.equal(await tick('2027-05-09T06:00:30Z'), 0, 'gleicher Befund, anders geschrieben');
    assert.equal(reviews, 2);
    assert.equal(sent.length, 1);
  });

  test('switched off per person; without review function nothing runs', async () => {
    const { newFindings } = await import('../src/routes/review.ts');
    const f = (severity: 'error' | 'warning' | 'hint', title: string) => ({ severity, title, text: '', itemIds: [], dayIds: [], suggestion: null });
    assert.deepEqual(newFindings([f('error', 'A')], [f('error', 'A'), f('warning', 'A'), f('hint', 'B')]).map((x) => x.severity), ['warning']);
    const s = await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { autoReview: false } });
    assert.equal(s.body.notifications.autoReview, false);
    const { runAutoReviewTick } = await import('../src/routes/review.ts');
    assert.deepEqual(runAutoReviewTick({ db: db as any, config: { defaultTz: 'Europe/Zurich' } as any, extractor: { model: 'x', extract: extractor.extract, check: extractor.check }, senders: { sender: sender as any, apns: null } }, Date.parse('2027-05-09T06:00:30Z')), []);
  });
});

describe('second backup copy (BACKUP_COPY_DIR)', () => {
  test('copies the newest backup and new documents, keeps N copies, reports a missing folder; shown in the status', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const { copyBackup, readBackupCopy } = await import('../src/backup.ts');
    const extern = fs.mkdtempSync(path.join(os.tmpdir(), 'bordbuch-extern-'));
    const ctx = await setup({ backups: 2 }, { backupCopyDir: extern });
    try {
      const db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
      // startDailyBackup ran once at start: backup made and copied.
      const first = readBackupCopy(db as any)!;
      assert.equal(first.ok, true, first.message);
      assert.match(first.file!, /^bordbuch-\d{4}-\d{2}-\d{2}\.db$/);
      assert.ok(fs.existsSync(path.join(extern, first.file!)));
      // Older copies beyond BACKUP_KEEP go; documents are mirrored.
      for (const d of ['2020-01-01', '2020-01-02', '2020-01-03']) fs.writeFileSync(path.join(extern, `bordbuch-${d}.db`), 'x');
      fs.mkdirSync(path.join(ctx.dataDir, 'uploads'), { recursive: true });
      fs.writeFileSync(path.join(ctx.dataDir, 'uploads', 'doc1.pdf'), '%PDF');
      const c = copyBackup(db as any, ctx.dataDir, extern, 2);
      assert.equal(c.ok, true);
      assert.equal(c.uploads, 1);
      assert.deepEqual(fs.readdirSync(extern).filter((f) => f.endsWith('.db')).sort(), ['bordbuch-2020-01-03.db', first.file]);
      assert.ok(fs.existsSync(path.join(extern, 'uploads', 'doc1.pdf')));
      // Status page shows it.
      const admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      const st = (await ctx.call('GET', '/api/admin/status', admin)).body;
      assert.equal(st.backup.copy.ok, true);
      assert.equal(st.backup.copy.dir, extern);
      // Missing mount: error, nothing created.
      const gone = path.join(extern, 'fehlt');
      const bad = copyBackup(db as any, ctx.dataDir, gone, 2);
      assert.equal(bad.ok, false);
      assert.match(bad.message, /fehlt/);
      assert.equal(fs.existsSync(gone), false);
      db.close();
    } finally {
      await ctx.cleanup();
      fs.rmSync(extern, { recursive: true, force: true });
    }
  });
});

describe('entry requirements checklist', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let token = '';
  let tripId = '';
  let lastInput: any = null;
  let release: () => void = () => {};
  const extractor: Extractor = {
    model: 'fake',
    async extract() {
      throw new Error('nicht gebraucht');
    },
    async entryCheck(input) {
      lastInput = input;
      await new Promise<void>((r) => (release = r));
      return { summary: 'ETIAS nötig.', searches: 2, queries: ['etias schweiz'], points: [{ country: 'Italien', topic: 'passport', title: 'Identitätskarte genügt', text: 'Gültig für die Dauer des Aufenthalts.', source: { title: 'EDA', url: 'https://www.eda.admin.ch/italien' } }] };
    },
    async check() {},
  };

  before(async () => {
    ctx = await setup({ extractor });
    token = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', token, { title: 'Mittelmeer', kind: 'cruise' })).body.trip.id;
    await ctx.call('POST', `/api/trips/${tripId}/cruises`, token, {
      shipName: 'MS Aurora', bookingRef: 'GEHEIM-1',
      days: [
        { date: '2030-05-10', kind: 'embarkation', portName: 'Genua', country: 'Italien', timezone: 'Europe/Rome' },
        { date: '2030-05-11', kind: 'sea' },
        { date: '2030-05-12', kind: 'port', portName: 'Tunis', country: 'Tunesien', timezone: 'Africa/Tunis' },
      ],
    });
    await ctx.call('POST', `/api/trips/${tripId}/items`, token, { type: 'flight', title: 'Flug', startLocal: '2030-05-10T07:00', confirmation: 'PNR123', details: { from: 'ZRH', to: 'GOA' } });
  });
  after(() => ctx.cleanup());

  test('only points with a source from the search survive', async () => {
    const { cleanEntry } = await import('../src/ai/entry.ts');
    const out = cleanEntry(
      { summary: ' s ', points: [
        { country: 'Tunesien', topic: 'passport', title: 'Reisepass 6 Monate gültig', text: 't', sourceUrl: 'https://www.eda.admin.ch/tunesien' },
        { country: 'Tunesien', topic: 'visa', title: 'Visum', text: 'erfunden', sourceUrl: 'https://irgendwo.example' },
        { country: 'Tunesien', topic: 'passport', title: 'reisepass 6 monate gültig', text: 'doppelt', sourceUrl: 'https://www.eda.admin.ch/tunesien' },
      ] },
      [{ title: 'EDA', url: 'https://www.eda.admin.ch/tunesien' }],
    );
    assert.deepEqual(out.points.map((p) => p.title), ['Reisepass 6 Monate gültig']);
    assert.equal(out.summary, 's');
  });

  test('needs a nationality; runs in the background; sends places, no booking numbers; shown in readiness', async () => {
    const r0 = await ctx.call('GET', `/api/trips/${tripId}/entry`, token);
    assert.deepEqual([r0.body.nationality, r0.body.check, r0.body.available], [null, null, true]);
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/entry`, token, {})).status, 400);
    assert.equal((await ctx.call('GET', '/api/ai/status', token)).body.entryCheck, true);
    await ctx.call('PATCH', '/api/me/settings', token, { nationality: 'Schweiz' });
    let ready = (await ctx.call('GET', `/api/trips/${tripId}/readiness`, token)).body.points;
    assert.equal(ready.find((p: any) => p.code === 'entry_missing')?.title, 'Einreise noch nicht geprüft');
    const started = await ctx.call('POST', `/api/trips/${tripId}/entry`, token, {});
    assert.equal(started.status, 202);
    assert.equal(started.body.check.status, 'pending');
    assert.equal((await ctx.call('POST', `/api/trips/${tripId}/entry`, token, {})).status, 409, 'läuft schon');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(lastInput.nationality, 'Schweiz');
    assert.deepEqual(lastInput.places, ['2030-05-10 Flug ZRH → GOA', '2030-05-10 Genua, Italien (Einschiffung)', '2030-05-12 Tunis, Tunesien (Hafen mit Landgang)']);
    assert.doesNotMatch(JSON.stringify(lastInput), /GEHEIM|PNR123/);
    release();
    await new Promise((r) => setTimeout(r, 20));
    const done = (await ctx.call('GET', `/api/trips/${tripId}/entry`, token)).body;
    assert.equal(done.check.status, 'done');
    assert.equal(done.check.points[0].source.url, 'https://www.eda.admin.ch/italien');
    assert.equal(done.stale, false);
    ready = (await ctx.call('GET', `/api/trips/${tripId}/readiness`, token)).body.points;
    const entry = ready.find((p: any) => p.code === 'entry');
    assert.equal(entry.text, 'Italien: Identitätskarte genügt');
    assert.equal(entry.target, 'entry');
    // A new place makes it outdated.
    await ctx.call('POST', `/api/trips/${tripId}/items`, token, { type: 'hotel', title: 'Hotel Tunis', startLocal: '2030-05-12T14:00' });
    assert.equal((await ctx.call('GET', `/api/trips/${tripId}/entry`, token)).body.stale, true);
    ready = (await ctx.call('GET', `/api/trips/${tripId}/readiness`, token)).body.points;
    assert.equal(ready.find((p: any) => p.code === 'entry_missing')?.title, 'Einreise-Prüfung veraltet');
  });
});

describe('search in document content', () => {
  test('pieces overlap and cut at words; cosine', async () => {
    const { chunkText, cosine } = await import('../src/docsearch.ts');
    const long = Array.from({ length: 400 }, (_, i) => `wort${i}`).join(' ');
    const parts = chunkText(long);
    assert.ok(parts.length >= 3);
    assert.ok(parts.every((p) => p.length <= 900));
    assert.ok(parts[1]!.startsWith('wort'), 'Schnitt an Wortgrenze');
    const lastOfFirst = parts[0]!.split(' ').at(-1)!;
    assert.ok(parts[1]!.includes(lastOfFirst), 'Überlappung');
    assert.equal(cosine([1, 0], [1, 0]), 1);
    assert.equal(cosine([1, 0], [0, 1]), 0);
    assert.equal(chunkText('   ').length, 0);
  });

  test('indexes text files and the analysis; finds by words; with Ollama also by meaning; falls back to words when Ollama is away', async () => {
    const { indexDocuments, searchDocuments } = await import('../src/docsearch.ts');
    const ctx = await setup();
    try {
      const token = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      const tripId = (await ctx.call('POST', '/api/trips', token, { title: 'Rom', kind: 'city' })).body.trip.id;
      const up = (name: string, text: string) => upload(ctx.app, token, `/api/trips/${tripId}/attachments`, name, 'text/plain', text);
      const a = (await up('hotel.txt', 'Hotel Artemide, Via Nazionale 22. Frühstück von 7 bis 10 Uhr. Check-in ab 14 Uhr.')).body;
      const b = (await up('faehre.txt', 'Fähre Neapel Capri, Abfahrt 09:15 vom Molo Beverello. Bitte 30 Minuten vorher am Hafen sein.')).body;
      const db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
      db.prepare('UPDATE attachments SET analysis = ? WHERE id = ?').run(JSON.stringify({ documentKind: 'Hotelbuchung', summary: 'Zimmer mit Seeblick', items: [{ title: 'Hotel Artemide', confirmation: 'AB12345' }], cruise: null }), a.id);
      const uploadDir = path.join(ctx.dataDir, 'uploads');
      assert.equal(await indexDocuments(db as any, uploadDir, null), 2);
      assert.equal(await indexDocuments(db as any, uploadDir, null), 0, 'schon indexiert');
      const r = await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=${encodeURIComponent('frühstück')}`, token);
      assert.equal(r.status, 200);
      assert.deepEqual([r.body.documents, r.body.indexed, r.body.meaning], [2, 2, false]);
      assert.deepEqual(r.body.results.map((x: any) => [x.filename, x.how]), [['hotel.txt', 'words']]);
      assert.match(r.body.results[0].snippet, /Frühstück von 7 bis 10/);
      assert.equal((await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=AB12345`, token)).body.results[0].attachmentId, a.id, 'Buchungsnummer aus der Analyse');
      assert.equal((await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=hafen%20artemide`, token)).body.results.length, 0, 'alle Wörter nötig');
      // Ollama appears: pieces get embeddings (fake: "hafen"/"fähre" points one way, everything else the other).
      const vec = (t: string) => (/hafen|fähre|schiff|ablegen/i.test(t) ? [1, 0.1, 0] : [0, 0.1, 1]);
      let calls = 0;
      let down = false;
      const ollamaFetch = (async (_url: string, init: any) => {
        calls++;
        if (down) throw new Error('aus');
        const { input } = JSON.parse(init.body);
        return new Response(JSON.stringify({ embeddings: input.map(vec) }), { status: 200 });
      }) as unknown as typeof fetch;
      assert.equal(await indexDocuments(db as any, uploadDir, { url: 'http://mac:11434', model: 'bge-m3', fetch: ollamaFetch }), 2, 'Einbettungen nachgetragen');
      assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM doc_index WHERE status = 'embedded'").get() as any).n), 2);
      const hits = searchDocuments(db as any, tripId, 'wann ablegen', vec('ablegen'));
      assert.deepEqual(hits.map((h) => [h.attachmentId, h.how]), [[b.id, 'meaning']]);
      // The route asks Ollama for the query only when configured; here it is not, so words only.
      assert.equal((await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=ablegen`, token)).body.results.length, 0);
      down = true;
      assert.ok(calls >= 1);
      // Deleting a document removes its pieces.
      await ctx.call('DELETE', `/api/attachments/${b.id}`, token);
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM doc_chunks WHERE attachment_id = ?').get(b.id) as any).n), 0);
      db.close();
    } finally {
      await ctx.cleanup();
    }
  });
});

describe('search by meaning through the route (Ollama configured)', () => {
  test('query embedding from Ollama; without answer still by words', async () => {
    const { indexDocuments } = await import('../src/docsearch.ts');
    const vec = (t: string) => (/hafen|fähre|ablegen/i.test(t) ? [1, 0, 0] : [0, 0, 1]);
    let down = false;
    const ollamaFetch = (async (_url: string, init: any) => {
      if (down) throw new Error('aus');
      const { input } = JSON.parse(init.body);
      return new Response(JSON.stringify({ embeddings: input.map(vec) }), { status: 200 });
    }) as unknown as typeof fetch;
    const ctx = await setup({ ollamaFetch }, { ollamaUrl: 'http://mac:11434' });
    try {
      const token = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      const tripId = (await ctx.call('POST', '/api/trips', token, { title: 'Capri', kind: 'city' })).body.trip.id;
      await upload(ctx.app, token, `/api/trips/${tripId}/attachments`, 'faehre.txt', 'text/plain', 'Fähre Neapel Capri, Abfahrt 09:15 vom Molo Beverello.');
      const db = new DatabaseSync(path.join(ctx.dataDir, 'bordbuch.db'));
      await indexDocuments(db as any, path.join(ctx.dataDir, 'uploads'), { url: 'http://mac:11434', model: 'bge-m3', fetch: ollamaFetch });
      db.close();
      const r = (await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=wann%20ablegen`, token)).body;
      assert.equal(r.meaning, true);
      assert.deepEqual(r.results.map((x: any) => [x.filename, x.how]), [['faehre.txt', 'meaning']]);
      down = true;
      const r2 = (await ctx.call('GET', `/api/trips/${tripId}/doc-search?q=Beverello`, token)).body;
      assert.equal(r2.meaning, false);
      assert.equal(r2.results[0].how, 'words');
    } finally {
      await ctx.cleanup();
    }
  });
});
