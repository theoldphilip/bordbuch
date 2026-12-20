/** 1.8.0: own sign-ins and access for programs (create, list, use, remove). */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.ts';

let ctx: Awaited<ReturnType<typeof setup>>;
let admin = '';
let anna = '';

before(async () => {
  ctx = await setup({});
  admin = (await ctx.call('POST', '/api/setup', undefined, { username: 'philip', displayName: 'Philip', password: 'geheim123' })).body.token;
  await ctx.call('POST', '/api/users', admin, { username: 'anna', displayName: 'Anna', password: 'annapass1' });
  anna = (await ctx.call('POST', '/api/auth/login', undefined, { username: 'anna', password: 'annapass1', deviceName: 'iPhone-App' })).body.token;
});
after(async () => ctx.cleanup());

test('access for a program: token shown once, works like a sign-in, listed without the token, removable', async () => {
  assert.equal((await ctx.call('POST', '/api/me/tokens', admin, { name: '' })).status, 400);
  const made = await ctx.call('POST', '/api/me/tokens', admin, { name: 'Claude' });
  assert.equal(made.status, 201);
  assert.equal(made.body.deviceName, 'Claude');
  assert.match(made.body.token, /^[\w-]{40,}$/);

  const trip = await ctx.call('POST', '/api/trips', made.body.token, { title: 'Von Claude angelegt', kind: 'city' });
  assert.equal(trip.status, 201, 'der Zugang kann Reisen anlegen');

  const list = (await ctx.call('GET', '/api/me/tokens', admin)).body as any[];
  assert.deepEqual(list.map((t) => t.deviceName).sort(), ['Claude', 'Einrichtung']);
  assert.equal(list.find((t) => t.deviceName === 'Einrichtung').current, true);
  assert.doesNotMatch(JSON.stringify(list), new RegExp(made.body.token));
  assert.ok(list.every((t) => /^[0-9a-f]{16}$/.test(t.id)));

  assert.equal((await ctx.call('DELETE', `/api/me/tokens/${made.body.id}`, anna)).status, 404, 'fremde Zugänge nicht löschbar');
  assert.equal((await ctx.call('DELETE', `/api/me/tokens/${made.body.id}`, admin)).status, 204);
  assert.equal((await ctx.call('GET', '/api/trips', made.body.token)).status, 401, 'nach dem Entfernen ungültig');
});

test('everyone sees only their own sign-ins', async () => {
  const list = (await ctx.call('GET', '/api/me/tokens', anna)).body as any[];
  assert.deepEqual(list.map((t) => t.deviceName), ['iPhone-App']);
});
