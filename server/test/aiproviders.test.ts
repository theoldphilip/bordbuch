import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.ts';
import { createOpenAIExtractor, createOpenAIPrimitives } from '../src/ai/openai.ts';
import { createGeminiExtractor, createGeminiPrimitives } from '../src/ai/gemini.ts';
import { createOllamaExtractor, createOllamaPrimitives } from '../src/ai/ollama.ts';
import { priceFor } from '../src/ai/usage.ts';
import { chainExtractor, type ExtractorFactory } from '../src/ai/providers.ts';
import { reviewSchema } from '../src/ai/review.ts';
import { ExtractionError, type Extractor } from '../src/ai/types.ts';
import type { AiResult } from '../src/ai/schema.ts';

type Call = { url: string; init: RequestInit; body: any };

/** A stand-in for fetch: records each request and answers from a list. */
function fakeFetch(answers: ((c: Call) => { status?: number; json?: unknown; text?: string; headers?: Record<string, string> })[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    const c: Call = { url: String(url), init, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    const a = (answers[calls.length - 1] ?? answers[answers.length - 1])!(c);
    return new Response(a.text ?? JSON.stringify(a.json ?? {}), { status: a.status ?? 200, headers: a.headers });
  }) as typeof fetch;
  return { fn, calls };
}

const review = { summary: 'Alles gut', findings: [{ severity: 'hint', title: 'T', text: 'x', itemIds: [], dayIds: [], suggestion: null }] };
const openaiAnswer = (obj: unknown) => ({ json: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(obj), annotations: [] }] }] } });
const geminiAnswer = (obj: unknown) => ({ json: { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'überlege…', thought: true }, { text: JSON.stringify(obj) }] } }] } });
const flight = { now: '2027-05-08T07:00', fields: [{ key: 'gate', label: 'Gate' }, { key: 'terminal', label: 'Terminal' }], item: { type: 'flight', title: 'Zürich → Rom', startLocal: '2027-05-08T09:40', startTz: 'Europe/Zurich', endLocal: null, provider: 'SWISS', location: null, details: { flightNumber: 'LX 1726', from: 'ZRH' } } } as any;

describe('ChatGPT (OpenAI)', () => {
  test('structured answer: JSON schema, PDF as file, answer checked with zod', async () => {
    const f = fakeFetch([() => openaiAnswer(review)]);
    const p = createOpenAIPrimitives({ apiKey: 'sk-test-123456', model: 'gpt-test', fetch: f.fn });
    const out = await p.structured({ system: 'S', parts: [{ type: 'pdf', data: Buffer.from('%PDF'), filename: 'a.pdf' }, { type: 'text', text: 'T' }], schema: reviewSchema, name: 'x', maxTokens: 100 });
    assert.deepEqual(out, review);
    const c = f.calls[0]!;
    assert.equal(c.url, 'https://api.openai.com/v1/responses');
    assert.equal((c.init.headers as any).authorization, 'Bearer sk-test-123456');
    assert.equal(c.body.text.format.type, 'json_schema');
    assert.equal(c.body.text.format.strict, true);
    assert.equal(c.body.text.format.schema.$schema, undefined);
    assert.equal(c.body.input[0].content[0].type, 'input_file');
    assert.match(c.body.input[0].content[0].file_data, /^data:application\/pdf;base64,/);
  });

  test('an answer that does not fit the schema is refused, not passed on', async () => {
    const f = fakeFetch([() => openaiAnswer({ summary: 1 })]);
    const p = createOpenAIPrimitives({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn });
    await assert.rejects(p.structured({ system: 'S', parts: [], schema: reviewSchema, name: 'x', maxTokens: 10 }), /passte nicht/);
  });

  test('a schema the strict mode rejects is sent again without strict', async () => {
    const f = fakeFetch([() => ({ status: 400, text: '{"error":{"message":"Invalid schema for response_format"}}' }), () => openaiAnswer(review)]);
    const p = createOpenAIPrimitives({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn });
    await p.structured({ system: 'S', parts: [], schema: reviewSchema, name: 'x', maxTokens: 10 });
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1]!.body.text.format.strict, false);
  });

  test('readable errors: key, credit, model', async () => {
    for (const [status, text, re] of [[401, 'Incorrect API key', /Schlüssel wurde abgelehnt/], [429, 'insufficient_quota', /Guthaben/], [404, 'model', /Modell/]] as const) {
      const f = fakeFetch([() => ({ status, text })]);
      const p = createOpenAIPrimitives({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn });
      await assert.rejects(p.check(), re);
    }
  });

  test('day-of-travel lookup: only values with a page the search really returned', async () => {
    const f = fakeFetch([
      () => ({ json: { output: [
        { type: 'web_search_call', action: { type: 'search', query: 'LX 1726 gate', sources: [{ url: 'https://www.flughafen-zuerich.ch/abflug', title: 'Abflug' }] } },
        { type: 'message', content: [{ type: 'output_text', text: 'Gate B12 laut https://www.flughafen-zuerich.ch/abflug', annotations: [] }] },
      ] } }),
      (c) => {
        assert.match(c.body.input[0].content[0].text, /Gefundene Seiten:\n- Abflug: https:\/\/www\.flughafen-zuerich\.ch\/abflug/);
        return openaiAnswer({ summary: 'Gate gefunden', findings: [
          { key: 'gate', value: 'B12', sourceUrl: 'https://www.flughafen-zuerich.ch/abflug', note: null },
          { key: 'terminal', value: '2', sourceUrl: 'https://erfunden.example/seite', note: null },
        ] });
      },
    ]);
    const out = await createOpenAIExtractor({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn }).lookupPlace!(flight);
    assert.equal(f.calls[0]!.body.tools[0].type, 'web_search');
    assert.deepEqual(out.findings.map((x) => [x.key, x.value]), [['gate', 'B12']], 'Terminal ohne echte Quelle fällt weg');
    assert.deepEqual(out.queries, ['LX 1726 gate']);
  });
});

describe('Gemini', () => {
  test('structured answer: JSON schema, image inline, thinking parts ignored', async () => {
    const f = fakeFetch([() => geminiAnswer(review)]);
    const p = createGeminiPrimitives({ apiKey: 'AIza-test-1234', model: 'gemini-test', fetch: f.fn });
    const out = await p.structured({ system: 'S', parts: [{ type: 'image', data: Buffer.from('x'), mime: 'image/png', filename: 'a.png' }], schema: reviewSchema, name: 'x', maxTokens: 100 });
    assert.deepEqual(out, review);
    const c = f.calls[0]!;
    assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    assert.equal((c.init.headers as any)['x-goog-api-key'], 'AIza-test-1234');
    assert.equal(c.body.generationConfig.responseMimeType, 'application/json');
    assert.ok(c.body.generationConfig.responseJsonSchema.properties.summary);
    assert.deepEqual(c.body.contents[0].parts[0], { inlineData: { mimeType: 'image/png', data: Buffer.from('x').toString('base64') } });
  });

  test('a blocked answer is an error', async () => {
    const f = fakeFetch([() => ({ json: { promptFeedback: { blockReason: 'SAFETY' } } })]);
    const p = createGeminiPrimitives({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn });
    await assert.rejects(p.structured({ system: 'S', parts: [], schema: reviewSchema, name: 'x', maxTokens: 10 }), /abgelehnt/);
  });

  test('search: Google redirect links are resolved to the real page, which then counts as source', async () => {
    const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc';
    const f = fakeFetch([
      () => ({ json: { candidates: [{ content: { parts: [{ text: 'Gate B12' }] }, groundingMetadata: { webSearchQueries: ['LX1726 Gate'], groundingChunks: [{ web: { uri: redirect, title: 'flughafen-zuerich.ch' } }] } }] } }),
      (c) => {
        assert.equal(c.url, redirect);
        assert.equal(c.init.method, 'HEAD');
        return { status: 302, text: '', headers: { location: 'https://www.flughafen-zuerich.ch/abflug' } };
      },
      () => geminiAnswer({ summary: 'ok', findings: [{ key: 'gate', value: 'B12', sourceUrl: 'https://www.flughafen-zuerich.ch/abflug', note: null }] }),
    ]);
    const out = await createGeminiExtractor({ apiKey: 'k'.repeat(12), model: 'm', fetch: f.fn }).lookupPlace!(flight);
    assert.deepEqual(f.calls[0]!.body.tools, [{ googleSearch: {} }, { urlContext: {} }]);
    assert.deepEqual(out.findings.map((x) => [x.key, x.value, x.source.url]), [['gate', 'B12', 'https://www.flughafen-zuerich.ch/abflug']]);
  });
});

/** A small real PDF with one line of text per entry (Helvetica, one page). No lines = a page without text, like a scan. */
function makePdf(lines: string[]): Buffer {
  const content = `BT /F1 12 Tf 50 750 Td ${lines.map((l, i) => `${i ? '0 -16 Td ' : ''}(${l.replace(/[()\\]/g, '\\$&')}) Tj`).join(' ')} ET`;
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const off: number[] = [];
  objs.forEach((o, i) => {
    off.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

describe('Ollama (local)', () => {
  const url = 'http://192.168.1.20:11434/';
  const show = (capabilities: string[]) => () => ({ json: { capabilities } });
  const chat = (obj: unknown, extra: Record<string, unknown> = {}) => () => ({ json: { message: { role: 'assistant', content: JSON.stringify(obj) }, done: true, done_reason: 'stop', prompt_eval_count: 1200, eval_count: 300, ...extra } });

  test('structured answer: /api/chat with JSON schema, larger context, a PDF as its text', async () => {
    const f = fakeFetch([show(['completion', 'thinking']), chat(review)]);
    const p = createOllamaPrimitives({ url, model: 'qwen3:14b', fetch: f.fn });
    const pdf = makePdf(['Buchungsbestaetigung Hotel Roma', 'Check-in 2027-05-08, Check-out 2027-05-11']);
    const out = await p.structured({ system: 'S', parts: [{ type: 'pdf', data: pdf, filename: 'hotel.pdf' }, { type: 'text', text: 'Kontext' }], schema: reviewSchema, name: 'x', maxTokens: 900 });
    assert.deepEqual(out, review);
    assert.equal(f.calls[0]!.url, 'http://192.168.1.20:11434/api/show');
    const c = f.calls[1]!;
    assert.equal(c.url, 'http://192.168.1.20:11434/api/chat');
    assert.equal(c.body.model, 'qwen3:14b');
    assert.equal(c.body.stream, false);
    assert.equal(c.body.format.type, 'object');
    assert.equal(c.body.format.$schema, undefined);
    assert.equal(c.body.think, false, 'Denkmodus aus, sonst dauert es viel länger');
    assert.ok(c.body.options.num_ctx >= 32768);
    assert.equal(c.body.options.num_predict, 900);
    assert.equal(c.body.messages[0].role, 'system');
    assert.match(c.body.messages[1].content, /Check-in 2027-05-08/);
    assert.match(c.body.messages[1].content, /Kontext/);
    assert.equal(c.body.messages[1].images, undefined);
  });

  test('a scanned PDF (no text) is refused, so the next provider reads it', async () => {
    const f = fakeFetch([show(['completion']), chat(review)]);
    const p = createOllamaPrimitives({ url, model: 'm', fetch: f.fn });
    await assert.rejects(p.structured({ system: 'S', parts: [{ type: 'pdf', data: makePdf([]), filename: 'scan.pdf' }], schema: reviewSchema, name: 'x', maxTokens: 10 }), /scan\.pdf.*keinen Text/);
    assert.equal(f.calls.length, 1, 'keine Anfrage an das Modell');
  });

  test('images only with a model that can see; then sent as images, without think for models that do not think', async () => {
    const img = { type: 'image' as const, data: Buffer.from('PNGDATA'), mime: 'image/png', filename: 'foto.png' };
    const blind = fakeFetch([show(['completion'])]);
    await assert.rejects(createOllamaPrimitives({ url, model: 'qwen3:14b', fetch: blind.fn }).structured({ system: 'S', parts: [img], schema: reviewSchema, name: 'x', maxTokens: 10 }), /kann keine Bilder lesen/);
    const seeing = fakeFetch([show(['completion', 'vision']), chat(review)]);
    await createOllamaPrimitives({ url, model: 'gemma3:12b', fetch: seeing.fn }).structured({ system: 'S', parts: [img], schema: reviewSchema, name: 'x', maxTokens: 10 });
    const c = seeing.calls[1]!;
    assert.deepEqual(c.body.messages[1].images, [Buffer.from('PNGDATA').toString('base64')]);
    assert.equal('think' in c.body, false);
  });

  test('photo with a blind main model: the installed vision model reads it (1.6.0)', async () => {
    const img = { type: 'image' as const, data: Buffer.from('RECEIPT'), mime: 'image/jpeg', filename: 'beleg.jpg' };
    const f = fakeFetch([show(['completion', 'thinking']), () => ({ json: { models: [{ name: 'qwen3:14b' }, { name: 'qwen3-vl:8b' }] } }), show(['completion', 'vision']), chat(review)]);
    await createOllamaPrimitives({ url, model: 'qwen3:14b', visionModel: 'qwen3-vl:8b', fetch: f.fn }).structured({ system: 'S', parts: [img], schema: reviewSchema, name: 'x', maxTokens: 10 });
    const c = f.calls[3]!;
    assert.equal(c.body.model, 'qwen3-vl:8b');
    assert.deepEqual(c.body.messages[1].images, [Buffer.from('RECEIPT').toString('base64')]);
    // Not installed: refused with a hint, no chat request.
    const g = fakeFetch([show(['completion']), () => ({ json: { models: [{ name: 'qwen3:14b' }] } })]);
    await assert.rejects(createOllamaPrimitives({ url, model: 'qwen3:14b', visionModel: 'qwen3-vl:8b', fetch: g.fn }).structured({ system: 'S', parts: [img], schema: reviewSchema, name: 'x', maxTokens: 10 }), /qwen3-vl:8b ist nicht installiert/);
    assert.equal(g.calls.length, 2);
  });

  test('photo: the instruct variant goes first when it is installed, with a 2 minute limit and the date hint (1.11.1)', async (t) => {
    const img = { type: 'image' as const, data: Buffer.from('SCREEN'), mime: 'image/png', filename: 'bahn.png' };
    const limits: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, 'timeout', (ms: number) => (limits.push(ms), real(ms)));
    const run = async (installed: string[], parts: any[] = [img]) => {
      const f = fakeFetch([
        ...(parts[0].type === 'image' ? [show(['completion', 'thinking']), () => ({ json: { models: installed.map((name) => ({ name })) } }), show(['completion', 'vision'])] : [show(['completion'])]),
        chat(review),
      ]);
      await createOllamaPrimitives({ url, model: 'qwen3:14b', fetch: f.fn }).structured({ system: 'S', parts, schema: reviewSchema, name: 'x', maxTokens: 10 });
      return f.calls.at(-1)!.body;
    };
    const body = await run(['qwen3-vl:8b', 'qwen3:14b', 'qwen3-vl:8b-instruct']);
    assert.equal(body.model, 'qwen3-vl:8b-instruct');
    assert.equal(limits.at(-1), 120_000);
    assert.match(body.messages[1].content, /Im Bild steht kein Datum/);
    assert.match(body.messages[1].content, /Fahrtrichtung.*NICHT das Ziel des Reisenden/, 'sonst steht der Endbahnhof des Zuges als Ziel da');
    assert.equal((await run(['qwen3-vl:8b', 'qwen3:14b'])).model, 'qwen3-vl:8b', 'ohne instruct wie bisher');
    const text = await run([], [{ type: 'text', text: 'Mail' }]);
    assert.equal(limits.at(-1), 600_000, 'Text darf länger dauern');
    assert.doesNotMatch(text.messages[1].content, /Im Bild/);
  });

  test('cut off, empty or wrong answers are errors (then Claude steps in)', async () => {
    const run = (a: () => unknown) => createOllamaPrimitives({ url, model: 'm', fetch: fakeFetch([show([]), a as any]).fn }).structured({ system: 'S', parts: [], schema: reviewSchema, name: 'x', maxTokens: 10 });
    await assert.rejects(run(chat(review, { done_reason: 'length' })), /abgeschnitten/);
    await assert.rejects(run(() => ({ json: { message: { content: '' } } })), /leere Antwort/);
    await assert.rejects(run(chat({ summary: 1 })), /passte nicht/);
  });

  test('no web search: research and day-of-travel lookup refuse at once', async () => {
    const f = fakeFetch([show([])]);
    const e = createOllamaExtractor({ url, model: 'm', fetch: f.fn });
    await assert.rejects(e.lookupPlace!(flight), /kann nicht im Internet suchen/);
    assert.equal(f.calls.length, 0);
  });

  test('check: connection and installed model; readable errors', async () => {
    const ok = fakeFetch([() => ({ json: { models: [{ name: 'qwen3:14b' }, { name: 'gemma3:12b' }] } })]);
    await createOllamaPrimitives({ url, model: 'qwen3:14b', fetch: ok.fn }).check();
    assert.equal(ok.calls[0]!.url, 'http://192.168.1.20:11434/api/tags');
    const latest = fakeFetch([() => ({ json: { models: [{ name: 'llama3.2:latest' }] } })]);
    await createOllamaPrimitives({ url, model: 'llama3.2', fetch: latest.fn }).check();
    await assert.rejects(createOllamaPrimitives({ url, model: 'qwen3:32b', fetch: ok.fn }).check(), /qwen3:32b ist auf dem Mac nicht installiert.*Vorhanden: qwen3:14b, gemma3:12b/);
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    await assert.rejects(createOllamaPrimitives({ url, model: 'm', fetch: down }).check(), /Keine Verbindung zu Ollama unter http:\/\/192\.168\.1\.20:11434\..*OLLAMA_HOST/);
  });

  test('a local model costs nothing', () => {
    assert.deepEqual(priceFor('ollama', 'qwen3:14b', {}), { input: 0, output: 0, search: 0 });
  });
});

describe('fallback', () => {
  const result: AiResult = { suggestedTripTitle: null, documentKind: 'x', summary: 'x', items: [], cruise: null, warnings: [] };
  const fake = (model: string, fail?: string): Extractor => ({
    model,
    async extract() {
      if (fail) throw new ExtractionError(fail);
      return { ...result, summary: model };
    },
    async check() {
      if (fail) throw new ExtractionError(fail);
    },
  });

  test('the next provider steps in when the first fails; the model names who answered', async () => {
    const e = chainExtractor([{ id: 'anthropic', extractor: fake('claude-x', 'Guthaben leer') }, { id: 'openai', extractor: fake('gpt-x') }])!;
    const out = await e.extract({ files: [], context: {} as any });
    assert.equal(out.summary, 'gpt-x');
    assert.equal(e.model, 'ChatGPT (gpt-x)');
  });

  test('a change of provider is logged with its reason, without file names; no change, no line (1.11.1)', async () => {
    const lines: string[] = [];
    const second = { id: 'anthropic' as const, extractor: fake('claude-x') };
    await chainExtractor([{ id: 'ollama', extractor: fake('q', 'Ollama: „Rechnung Muster.pdf“ enthält keinen Text (gescannt?).') }, second], (m) => lines.push(m))!.extract({ files: [], context: {} as any });
    assert.deepEqual(lines, ['KI-Wechsel: Claude (claude-x) hat übernommen. Grund: Ollama: „…“ enthält keinen Text (gescannt?).']);
    await chainExtractor([{ id: 'ollama', extractor: fake('q') }, second], (m) => lines.push(m))!.extract({ files: [], context: {} as any });
    assert.equal(lines.length, 1);
  });

  test('when all fail, every reason is in the message', async () => {
    const e = chainExtractor([{ id: 'anthropic', extractor: fake('c', 'Guthaben leer') }, { id: 'gemini', extractor: fake('g', 'Gemini: Anfragelimit erreicht.') }])!;
    await assert.rejects(e.extract({ files: [], context: {} as any }), /Claude: Guthaben leer · Gemini: Anfragelimit erreicht\./);
  });

  test('Ollama first: what it cannot do (search) goes to Claude; what it can do stays local', async () => {
    const f = fakeFetch([() => ({ json: { capabilities: ['completion'] } }), () => ({ json: { message: { content: JSON.stringify(review) }, done_reason: 'stop' } })]);
    const claude: Extractor = { ...fake('claude-x'), lookupPlace: async () => ({ summary: 'von Claude', findings: [], searches: 1, queries: [] }) };
    const e = chainExtractor([{ id: 'ollama', extractor: createOllamaExtractor({ url: 'http://mac:11434', model: 'qwen3:14b', fetch: f.fn }) }, { id: 'anthropic', extractor: claude }])!;
    assert.equal((await e.lookupPlace!(flight)).summary, 'von Claude');
    assert.equal(e.model, 'Claude (claude-x)');
    assert.deepEqual(await e.review!({ outline: 'x', today: '2027-01-01', tripTitle: 'Rom', kind: 'city' } as any), review);
    assert.equal(e.model, 'Ollama (qwen3:14b)');
  });

  test('no provider, no AI', () => assert.equal(chainExtractor([]), null));
});

describe('AI settings (admin)', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let admin = '';
  let anna = '';
  const checked: string[] = [];
  const factory: ExtractorFactory = (id, key, model) => ({
    model,
    async extract() {
      if (id === 'anthropic') throw new ExtractionError('Guthaben leer');
      return { suggestedTripTitle: null, documentKind: 'x', summary: id, items: [], cruise: null, warnings: [] };
    },
    async check() {
      checked.push(`${id}:${key}`);
      if (key.includes('falsch')) throw new ExtractionError('Der API-Schlüssel wurde abgelehnt.');
    },
  });

  before(async () => {
    ctx = await setup({ aiFactory: factory });
    admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
    await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' });
    anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1' })).body.token;
  });
  after(async () => ctx.cleanup());

  test('admin only', async () => {
    assert.equal((await ctx.call('GET', '/api/ai/config', anna)).status, 403);
    assert.equal((await ctx.call('PUT', '/api/ai/config', anna, { primary: 'openai' })).status, 403);
  });

  test('without keys the AI is off', async () => {
    const c = (await ctx.call('GET', '/api/ai/config', admin)).body;
    assert.equal(c.primary, 'anthropic');
    assert.equal(c.fallback, true);
    assert.deepEqual(c.providers.map((p: any) => [p.id, p.configured]), [['anthropic', false], ['openai', false], ['gemini', false], ['ollama', false]]);
    assert.equal((await ctx.call('GET', '/api/ai/status', admin)).body.enabled, false);
  });

  test('a wrong key is tested and not saved', async () => {
    const r = await ctx.call('PUT', '/api/ai/config', admin, { providers: { openai: { key: 'sk-falsch-0000' } } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /^ChatGPT: Schlüssel nicht übernommen\./);
    assert.equal((await ctx.call('GET', '/api/ai/config', admin)).body.providers[1].configured, false);
  });

  test('keys are saved after a test, shown only as …abcd, and the AI works at once', async () => {
    const r = await ctx.call('PUT', '/api/ai/config', admin, { providers: { anthropic: { key: 'sk-ant-1111aaaa' }, openai: { key: 'sk-proj-2222bbbb', model: 'gpt-x' } } });
    assert.equal(r.status, 200);
    assert.ok(checked.includes('anthropic:sk-ant-1111aaaa') && checked.includes('openai:sk-proj-2222bbbb'));
    const raw = JSON.stringify(r.body);
    assert.ok(!raw.includes('sk-ant-1111aaaa') && !raw.includes('sk-proj-2222bbbb'), 'kein Schlüssel in der Antwort');
    assert.equal(r.body.providers[0].keyHint, '…aaaa');
    assert.equal(r.body.providers[1].model, 'gpt-x');
    assert.deepEqual(r.body.active.map((a: any) => a.id), ['anthropic', 'openai']);
    const s = (await ctx.call('GET', '/api/ai/status', admin)).body;
    assert.equal(s.enabled, true);
    assert.deepEqual(s.providers, ['Claude', 'ChatGPT']);
  });

  test('check reports each provider; switching the primary and turning off the fallback changes the order', async () => {
    const chk = await ctx.call('POST', '/api/ai/check', admin);
    assert.equal(chk.status, 200);
    assert.deepEqual(chk.body.results.map((x: any) => [x.id, x.ok]), [['anthropic', true], ['openai', true]]);
    const r = await ctx.call('PUT', '/api/ai/config', admin, { primary: 'openai', fallback: false });
    assert.deepEqual(r.body.active.map((a: any) => a.id), ['openai']);
    await ctx.call('PUT', '/api/ai/config', admin, { primary: 'anthropic', fallback: true });
  });

  test('a document is read by the fallback when the primary fails', async () => {
    const tripId = (await ctx.call('POST', '/api/trips', admin, { title: 'Rom' })).body.trip.id;
    const { upload } = await import('./helpers.ts');
    const up = await upload(ctx.app, admin, `/api/trips/${tripId}/documents`, 'a.pdf', 'application/pdf', '%PDF-1.4 x');
    assert.equal(up.body.attachment.analysisStatus, 'done');
    const a = await ctx.call('GET', `/api/attachments/${up.body.attachment.id}/analysis`, admin);
    assert.equal(a.body.summary, 'openai');
  });

  test('removing a key turns that provider off', async () => {
    const r = await ctx.call('PUT', '/api/ai/config', admin, { providers: { anthropic: { key: null }, openai: { key: null } } });
    assert.deepEqual(r.body.active, []);
    assert.equal((await ctx.call('GET', '/api/ai/status', admin)).body.enabled, false);
  });

  test('Ollama: address instead of key, checked, shown in full (not secret), no price needed', async () => {
    const bad = await ctx.call('PUT', '/api/ai/config', admin, { providers: { ollama: { key: 'mac-mini:11434' } } });
    assert.equal(bad.status, 400);
    const r = await ctx.call('PUT', '/api/ai/config', admin, { primary: 'ollama', providers: { ollama: { key: 'http://192.168.1.20:11434/', model: 'qwen3:14b' } } });
    assert.equal(r.status, 200);
    assert.ok(checked.includes('ollama:http://192.168.1.20:11434'), 'Adresse ohne Schrägstrich am Ende geprüft');
    const o = r.body.providers.find((p: any) => p.id === 'ollama');
    assert.deepEqual([o.configured, o.keyHint, o.model], [true, 'http://192.168.1.20:11434', 'qwen3:14b']);
    assert.equal(r.body.active[0].id, 'ollama');
    const wrong = await ctx.call('PUT', '/api/ai/config', admin, { providers: { ollama: { key: 'http://falsch:11434' } } });
    assert.match(wrong.body.error, /^Ollama: Adresse nicht übernommen\./);
    assert.deepEqual((await ctx.call('GET', '/api/ai/usage', admin)).body.missingPrices, []);
    await ctx.call('PUT', '/api/ai/config', admin, { primary: 'anthropic', providers: { ollama: { key: null, model: null } } });
  });

  test('a key from the .env is shown with its source and used', async () => {
    const env = await setup({ aiFactory: factory }, { geminiApiKey: 'AIza-env-9999' });
    try {
      const t = (await env.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
      const c = (await env.call('GET', '/api/ai/config', t)).body;
      assert.deepEqual([c.providers[2].source, c.providers[2].keyHint, c.providers[2].configured], ['env', '…9999', true]);
      assert.equal(c.providers[0].source, null);
      assert.deepEqual(c.active.map((a: any) => a.id), ['gemini'], 'Ausweich springt ein, auch wenn der Hauptanbieter keinen Schlüssel hat');
    } finally {
      await env.cleanup();
    }
  });
});
