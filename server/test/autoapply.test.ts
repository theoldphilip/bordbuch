import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, upload } from './helpers.ts';
import type { Extractor } from '../src/ai/types.ts';
import type { AiResult } from '../src/ai/schema.ts';
import type { ApnsSender } from '../src/apns.ts';
import type { PushMessage } from '../src/push.ts';
import { autoMessage, autoPlan } from '../src/apply.ts';
import type { AnalysisView, ItemProposal } from '../src/ai/proposals.ts';
import { normalizeExtraction, sameText } from '../src/ai/normalize.ts';
import { ollamaStatus } from '../src/ai/ollama.ts';

type AiItem = AiResult['items'][number];
const flight = (p: Partial<AiItem> = {}): AiItem => ({
  type: 'flight', title: 'Flug TX 4512', startLocal: '2027-05-13T07:15', startTz: 'Europe/Zurich', endLocal: '2027-05-13T09:05', endTz: 'Europe/Lisbon',
  location: null, confirmation: 'SW-2027-48213', provider: 'Testair', cost: null, currency: null, notes: null, cruiseDayId: null,
  details: [], infos: [], confidence: 'high', ...p,
});
const result = (items: AiItem[], p: Partial<AiResult> = {}): AiResult => ({
  suggestedTripTitle: 'Lissabon', documentKind: 'Flugbuchung', summary: 'Flüge', cruise: null, warnings: [], items, ...p,
});

// ---------------------------------------------------------------------------
describe('automatic apply: when is it safe', () => {
  const proposal = (p: Partial<ItemProposal> = {}): ItemProposal => ({
    index: 0, data: normalizeExtraction(result([flight()]), { today: '2027-01-01', defaultTz: 'Europe/Zurich', tripTitle: 'x', cruiseDays: [] }, 'm').items[0]!,
    confidence: 'high', match: null, problems: [], ...p,
  });
  const view = (items: ItemProposal[], p: Partial<AnalysisView> = {}): AnalysisView => ({
    suggestedTripTitle: null, documentKind: 'x', summary: 'x', warnings: [], model: 'm', analyzedAt: '', items, cruise: null, ...p,
  });

  test('only new entries with high confidence, no problems, no warnings, no cruise', () => {
    assert.deepEqual(autoPlan(view([proposal(), proposal({ index: 1 })]))?.items.map((i) => i.action), ['create', 'create']);
    assert.equal(autoPlan(view([proposal({ confidence: 'medium' })])), null, 'mittlere Sicherheit');
    assert.equal(autoPlan(view([proposal(), proposal({ confidence: 'low' })])), null, 'ein unsicherer Eintrag reicht');
    assert.equal(autoPlan(view([proposal({ problems: ['Beginn: fehlt'] })])), null, 'Problem');
    assert.equal(autoPlan(view([proposal()], { warnings: ['Datum unklar'] })), null, 'Warnung');
    assert.equal(autoPlan(view([proposal()], { cruise: { data: {} as any, match: null, newDays: 1, updatedDays: 0, problems: [] } })), null, 'Kreuzfahrt');
    assert.equal(autoPlan(view([])), null, 'nichts gefunden');
  });

  test('an update of an existing entry needs review; an identical one is skipped', () => {
    const match = (changes: string[]) => ({ itemId: 'i1', title: 'Flug', reason: 'Buchungsnummer', changes });
    assert.equal(autoPlan(view([proposal({ match: match(['Beginn']) })])), null);
    assert.deepEqual(autoPlan(view([proposal({ match: match([]) }), proposal({ index: 1 })]))?.items.map((i) => i.action), ['skip', 'create']);
    assert.equal(autoPlan(view([proposal({ match: match([]) })])), null, 'nur Bekanntes: nichts zu tun');
  });

  test('the notification lists what was added', () => {
    assert.deepEqual(autoMessage('buchung.pdf', ['Flug TX 4512']), { title: '✅ Automatisch übernommen: 1 Eintrag', body: 'buchung.pdf: Flug TX 4512. Rückgängig unter Dokumente.' });
    assert.match(autoMessage('m', ['a', 'b', 'c', 'd', 'e']).body, /^m: a, b, c und 2 weitere\./);
  });
});

describe('normalize: provider equal to the title is dropped', () => {
  const ctx = { today: '2027-01-01', defaultTz: 'Europe/Zurich', tripTitle: 'x', cruiseDays: [] };
  test('same words, any case or punctuation', () => {
    assert.ok(sameText('Hotel Miradouro Teste', 'HOTEL MIRADOURO-TESTE'));
    assert.ok(!sameText('Testair', 'Flug TX 4512'));
    assert.ok(!sameText(null, null));
    const hotel = flight({ type: 'hotel', title: 'Hotel Miradouro Teste', provider: 'Hotel Miradouro Teste' });
    assert.equal(normalizeExtraction(result([hotel]), ctx, 'm').items[0]!.provider, null);
    assert.equal(normalizeExtraction(result([flight()]), ctx, 'm').items[0]!.provider, 'Testair');
  });
});

// ---------------------------------------------------------------------------
describe('documents with several entries, automatic apply and undo', { timeout: 90_000 }, () => {
  /** What the fake AI reads, by file name. */
  const byName: Record<string, AiResult> = {
    'zwei.pdf': result([flight(), flight({ title: 'Flug TX 4513', startLocal: '2027-05-17T14:40', endLocal: '2027-05-17T18:25', startTz: 'Europe/Lisbon', endTz: 'Europe/Zurich' })]),
    'sicher.pdf': result([flight({ title: 'Flug TX 9001', startLocal: '2027-06-01T08:00' })]),
    'unsicher.pdf': result([flight({ title: 'Flug TX 9002', startLocal: '2027-06-02T08:00', confidence: 'medium' })]),
    'nochmal.pdf': result([flight({ title: 'Flug TX 9003', startLocal: '2027-06-03T08:00' })]),
  };
  const waiting: (() => void)[] = [];
  let hold = false;
  const extractor: Extractor = {
    model: 'fake-model',
    async extract({ files }) {
      if (hold) await new Promise<void>((r) => waiting.push(r));
      const name = files[0]!.filename;
      const text = files[0]!.data.toString('utf8');
      return byName[name] ?? (text.includes('HOTEL') ? result([flight({ type: 'hotel', title: 'Hotel Rio', startLocal: '2027-05-13T15:00', provider: null })]) : result([]));
    },
    async check() {},
  };
  const sent: PushMessage[] = [];
  const apns: ApnsSender = { async send(_t, message) { sent.push(message); return { ok: true }; } };
  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  let tripId = '';

  before(async () => {
    ctx = await setup({ extractor, apnsSender: apns });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Lissabon', kind: 'city', startDate: '2027-05-13', endDate: '2027-06-05' })).body.trip.id;
    await ctx.call('POST', '/api/push/apns', admin, { token: 'ab'.repeat(32), deviceName: 'iPhone-App' });
    await ctx.call('PATCH', '/api/me/settings', admin, { notifications: { enabled: true } });
  });
  after(async () => ctx.cleanup());

  const detail = async () => (await ctx.call('GET', `/api/trips/${tripId}`, admin)).body;
  const doc = async (id: string) => (await detail()).attachments.find((a: any) => a.id === id);
  const waitFor = async (cond: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 1000 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(await cond(), 'Bedingung nicht erreicht');
  };

  test('applied by hand: the document belongs to every entry it produced; deleting one entry keeps it', async () => {
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents`, 'zwei.pdf', 'application/pdf', '%PDF-1.4 x');
    const id = up.body.attachment.id;
    assert.deepEqual(up.body.attachment.itemIds, []);
    const analysis = (await ctx.call('GET', `/api/attachments/${id}/analysis`, admin)).body;
    const applied = await ctx.call('POST', `/api/attachments/${id}/apply`, admin, { items: analysis.items.map((p: any) => ({ action: 'create', data: p.data })) });
    assert.equal(applied.status, 200);
    const [out, back] = applied.body.createdItemIds;
    assert.deepEqual(applied.body.attachment.itemIds, [out, back]);
    assert.equal(applied.body.attachment.itemId, out, 'Haupteintrag für ältere Clients');
    assert.equal(applied.body.attachment.autoApplied, null);

    assert.equal((await ctx.call('DELETE', `/api/items/${out}`, admin)).status, 204);
    const kept = await doc(id);
    assert.ok(kept, 'Dokument bleibt, weil es auch zum Rückflug gehört');
    assert.deepEqual(kept.itemIds, [back]);
    assert.equal(kept.itemId, back);
    assert.equal((await ctx.call('GET', `/api/attachments/${id}`, admin)).status, 200, 'Datei noch da');

    assert.equal((await ctx.call('DELETE', `/api/items/${back}`, admin)).status, 204);
    assert.equal(await doc(id), undefined, 'mit dem letzten Eintrag geht das Dokument');
  });

  test('PATCH sets several entries; itemId alone sets exactly one; foreign entries are refused', async () => {
    const a = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'flight', title: 'Hin', startLocal: '2027-05-13T07:15' })).body.id;
    const b = (await ctx.call('POST', `/api/trips/${tripId}/items`, admin, { type: 'flight', title: 'Zurück', startLocal: '2027-05-17T14:40' })).body.id;
    const id = (await upload(ctx.app, admin, `/api/trips/${tripId}/attachments`, 'ticket.png', 'image/png', 'x')).body.id;
    const both = await ctx.call('PATCH', `/api/attachments/${id}`, admin, { itemIds: [b, a, b] });
    assert.equal(both.status, 200);
    assert.deepEqual(both.body.itemIds, [b, a]);
    assert.deepEqual((await doc(id)).itemIds, [b, a]);
    assert.deepEqual((await ctx.call('PATCH', `/api/attachments/${id}`, admin, { itemId: a })).body.itemIds, [a]);
    assert.deepEqual((await ctx.call('PATCH', `/api/attachments/${id}`, admin, { itemIds: [] })).body.itemIds, []);
    const other = (await ctx.call('POST', '/api/trips', admin, { title: 'Andere' })).body.trip.id;
    const foreign = (await ctx.call('POST', `/api/trips/${other}/items`, admin, { type: 'note', title: 'x', startLocal: '2027-01-01' })).body.id;
    assert.equal((await ctx.call('PATCH', `/api/attachments/${id}`, admin, { itemIds: [a, foreign] })).status, 400);
  });

  test('switched off (default): a safe document from the background still waits for review', async () => {
    assert.equal((await ctx.call('GET', '/api/me/settings', admin)).body.autoApply, false);
    sent.length = 0;
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents?background=1`, 'nochmal.pdf', 'application/pdf', '%PDF-1.4 x');
    await waitFor(() => sent.length === 1);
    assert.equal((await doc(up.body.attachment.id)).analysisStatus, 'done');
    assert.equal(sent[0]!.title, '📄 Dokument gelesen');
  });

  test('switched on: a safe document from the background is applied and can be undone', async () => {
    assert.equal((await ctx.call('PATCH', '/api/me/settings', admin, { autoApply: true })).body.autoApply, true);
    sent.length = 0;
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents?background=1`, 'sicher.pdf', 'application/pdf', '%PDF-1.4 x');
    assert.equal(up.status, 202);
    await waitFor(() => sent.length === 1);
    const id = up.body.attachment.id;
    const d = await doc(id);
    assert.equal(d.analysisStatus, 'applied');
    assert.equal(d.autoApplied.itemCount, 1);
    const item = (await detail()).items.find((i: any) => i.title === 'Flug TX 9001');
    assert.ok(item, 'Eintrag angelegt');
    assert.deepEqual(d.itemIds, [item.id]);
    assert.equal(sent[0]!.title, '✅ Automatisch übernommen: 1 Eintrag');
    assert.equal(sent[0]!.body, 'sicher.pdf: Flug TX 9001. Rückgängig unter Dokumente.');
    assert.equal(sent[0]!.documentId, id);

    const undo = await ctx.call('POST', `/api/attachments/${id}/undo-auto`, admin);
    assert.equal(undo.status, 200);
    assert.deepEqual({ removed: undo.body.removed, kept: undo.body.kept }, { removed: 1, kept: 0 });
    assert.equal(undo.body.attachment.analysisStatus, 'done', 'Vorschläge wieder zum Prüfen');
    assert.equal(undo.body.attachment.autoApplied, null);
    assert.deepEqual(undo.body.attachment.itemIds, []);
    assert.equal((await detail()).items.some((i: any) => i.title === 'Flug TX 9001'), false);
    assert.equal((await ctx.call('GET', `/api/attachments/${id}/analysis`, admin)).status, 200, 'Analyse noch da');
    assert.equal((await ctx.call('POST', `/api/attachments/${id}/undo-auto`, admin)).status, 409, 'nur einmal');
  });

  test('switched on, but not safe: waits for review as before', async () => {
    sent.length = 0;
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents?background=1`, 'unsicher.pdf', 'application/pdf', '%PDF-1.4 x');
    await waitFor(() => sent.length === 1);
    assert.equal((await doc(up.body.attachment.id)).analysisStatus, 'done');
    assert.equal(sent[0]!.title, '📄 Dokument gelesen');
    assert.equal((await ctx.call('POST', `/api/attachments/${up.body.attachment.id}/undo-auto`, admin)).status, 409);
  });

  test('undo keeps an entry that was changed by hand afterwards', async () => {
    sent.length = 0;
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents?background=1`, 'nochmal.pdf', 'application/pdf', '%PDF-1.4 y');
    // The analysis from the earlier test is still open with the same flight: identical entry, so here it is new again.
    await waitFor(() => sent.length === 1);
    const d = await doc(up.body.attachment.id);
    assert.equal(d.analysisStatus, 'applied', 'Flug TX 9003 war noch nicht übernommen');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await ctx.call('PATCH', `/api/items/${d.itemIds[0]}`, admin, { notes: 'Sitz 12A' })).status, 200);
    const undo = await ctx.call('POST', `/api/attachments/${d.id}/undo-auto`, admin);
    assert.deepEqual({ removed: undo.body.removed, kept: undo.body.kept }, { removed: 0, kept: 1 });
    assert.ok((await detail()).items.some((i: any) => i.id === d.itemIds[0]), 'geänderter Eintrag bleibt');
  });

  test('shared or mailed booking that fits one trip: applied automatically with its grouped files, undo brings the group back', async () => {
    sent.length = 0;
    const b = '----share-test';
    const parts = [{ filename: 'seite1.png', content: 'HOTEL 2027-05-13' }, { filename: 'seite2.png', content: 'x' }]
      .map((p) => `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${p.filename}"\r\nContent-Type: image/png\r\n\r\n${p.content}\r\n`);
    const res = await ctx.app.inject({ method: 'POST', url: '/api/mail/inbox', headers: { authorization: `Bearer ${admin}`, 'content-type': `multipart/form-data; boundary=${b}` }, payload: Buffer.from([...parts, `--${b}--\r\n`].join('')) });
    const r = res.json() as any;
    assert.equal(r.outcome, 'assigned');
    const t = await detail();
    const lead = t.attachments.find((a: any) => a.id === r.documentId);
    const member = t.attachments.find((a: any) => a.filename === 'seite2.png');
    const hotel = t.items.find((i: any) => i.title === 'Hotel Rio');
    assert.ok(hotel);
    assert.equal(lead.analysisStatus, 'applied');
    assert.equal(member.analysisStatus, 'applied');
    assert.deepEqual(member.itemIds, [hotel.id]);
    assert.equal(sent[0]!.title, '✅ Automatisch übernommen: 1 Eintrag · Lissabon');

    await ctx.call('POST', `/api/attachments/${lead.id}/undo-auto`, admin);
    const after = await detail();
    assert.equal(after.attachments.find((a: any) => a.id === lead.id).analysisStatus, 'done');
    assert.equal(after.attachments.find((a: any) => a.id === member.id).analysisStatus, 'grouped');
    const analysis = (await ctx.call('GET', `/api/attachments/${lead.id}/analysis`, admin)).body;
    assert.deepEqual(analysis.files.map((f: any) => f.filename), ['seite1.png', 'seite2.png'], 'Gruppe wieder vollständig');
    assert.equal(after.items.some((i: any) => i.title === 'Hotel Rio'), false);
  });
});

// ---------------------------------------------------------------------------
describe('Ollama on the status page', { timeout: 30_000 }, () => {
  const fakeOllama = (opts: { down?: boolean } = {}) => (async (url: string | URL | Request) => {
    if (opts.down) throw new Error('connect ECONNREFUSED');
    const p = new URL(String(url)).pathname;
    const body = p === '/api/version' ? { version: '0.13.0' } : p === '/api/tags' ? { models: [{ name: 'qwen3:14b' }, { name: 'bge-m3:latest' }] } : p === '/api/ps' ? { models: [{ name: 'qwen3:14b' }] } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  test('reachable, model installed and loaded', async () => {
    const s = await ollamaStatus('http://mac:11434/', 'qwen3:14b', fakeOllama());
    assert.deepEqual(s, { url: 'http://mac:11434', model: 'qwen3:14b', reachable: true, version: '0.13.0', installed: true, loaded: ['qwen3:14b'], error: null });
    assert.equal((await ollamaStatus('http://mac:11434', 'llama3', fakeOllama())).installed, false);
    const down = await ollamaStatus('http://mac:11434', 'qwen3:14b', fakeOllama({ down: true }));
    assert.equal(down.reachable, false);
    assert.match(down.error!, /^Nicht erreichbar/);
  });

  test('shown under ai.ollama for the admin only when Ollama is configured', async () => {
    const withOllama = await setup({ ollamaFetch: fakeOllama() }, { ollamaUrl: 'http://mac:11434' });
    const admin = (await withOllama.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    const s = (await withOllama.call('GET', '/api/admin/status', admin)).body;
    assert.equal(s.ai.ollama.reachable, true);
    assert.deepEqual(s.ai.ollama.loaded, ['qwen3:14b']);
    await withOllama.cleanup();

    const without = await setup({ ollamaFetch: fakeOllama() });
    const a2 = (await without.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    assert.equal((await without.call('GET', '/api/admin/status', a2)).body.ai.ollama, null);
    await without.cleanup();
  });
});
