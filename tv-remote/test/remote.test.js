import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseReply } from '../lib/discover.js';
import { startFakeTV } from '../lib/fake-tv.js';
import { TV } from '../lib/tv.js';
import { createApp, isPrivateAddress } from '../server.js';

async function start(t, fakeOptions = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-remote-test-'));
  const app = await createApp({ dataDir, demo: true, fakeOptions: { acceptAfter: 50, ...fakeOptions } });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await app.stop(); fs.rmSync(dataDir, { recursive: true }); });
  const post = async (name, body = {}, headers = {}) => {
    const res = await fetch(`${base}/api/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { code: res.status, ...(await res.json()) };
  };
  const state = async () => {
    const res = await fetch(`${base}/api/events`);
    const reader = res.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return JSON.parse(new TextDecoder().decode(value).slice(6));
  };
  const until = async (check) => {
    for (let i = 0; i < 150; i++) {
      const s = await state();
      if (check(s)) return s;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`Timed out. State: ${JSON.stringify(await state())}`);
  };
  return { ...app, base, dataDir, post, until };
}
const connected = (s) => s.status === 'connected';

test('pairs once, then reconnects without asking again', async (t) => {
  const { until, post, dataDir, fake } = await start(t, { acceptAfter: 200 });
  await until((s) => s.status === 'prompt');
  await until(connected);
  const key = fs.readFileSync(path.join(dataDir, 'key-demo'), 'utf8');
  await post('connect', { host: 'demo' });
  await until(connected);
  assert.deepEqual([...fake.keys], [key]);
});

test('typing, deleting and Enter reach the TV', async (t) => {
  const { until, post, fake } = await start(t);
  await until(connected);
  await post('app', { id: 'com.webos.app.browser' });
  await until((s) => s.textReady === true);
  assert.equal((await post('type', { text: 'hello مرحبا 😀' })).code, 200);
  await post('erase', { count: 1 });
  assert.equal(fake.text, 'hello مرحبا ');
  await post('submit');
  await until((s) => s.screen.lastButton === 'SUBMIT');
});

test('channels: list, open, up/down, and opening one from another app', async (t) => {
  const { until, post } = await start(t);
  await until((s) => s.channel?.number === '2-1');
  const { items } = await post('channels');
  assert.equal(items.length, 6);
  await post('channel', { id: items[2].id });
  await until((s) => s.channel?.name === 'Movies HD');
  await post('button', { name: 'CHANNELUP' });
  await until((s) => s.channel?.name === 'Kids Club');
  await post('app', { id: 'netflix' });
  await until((s) => s.app === 'netflix' && s.channel === null);
  assert.equal((await post('channel', { number: '5-1' })).code, 200);
  await until((s) => s.channel?.name === 'Sports One');
  assert.match((await post('channel', { number: '999' })).error, /couldn’t open channel 999/);
});

test('fast button presses stay in order, and odd ones are refused', async (t) => {
  const fake = await startFakeTV({ acceptAfter: 10 });
  const tv = new TV({ url: fake.url, clientKey: '', saveKey: (k, cb) => cb(), learnMac: false });
  t.after(async () => { await tv.close(); await fake.stop(); });
  await new Promise((r) => tv.on('state', () => connected(tv.state) && r()));
  const digits = [...'31415926535897932384'];
  await Promise.all(digits.map((d) => tv.button(d)));
  for (let i = 0; i < 100 && fake.buttons.length < digits.length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(fake.buttons, digits);
  assert.throws(() => tv.button('X\ntype:evil'));
});

test('trying again while the TV is off goes back to offline', async (t) => {
  const tv = new TV({ url: 'ws://127.0.0.1:1', clientKey: 'x', learnMac: false });
  tv.retryWait = 200;
  t.after(() => tv.close());
  const is = (status) => new Promise((r) => { const c = () => tv.state.status === status && r(); tv.on('state', c); c(); });
  await is('offline');
  tv.retry();
  assert.equal(tv.state.status, 'connecting');
  await is('offline');
});

test('volume and mute', async (t) => {
  const { until, post } = await start(t);
  await until((s) => s.volume === 12);
  await post('volume', { direction: 1 });
  await until((s) => s.volume === 13);
  await post('mute');
  await until((s) => s.muted === true);
  await post('mute');
  await until((s) => s.muted === false);
});

test('a TV without channels gives a clear message, then reconnects', async (t) => {
  const { until, post } = await start(t, { noChannels: true });
  await until(connected);
  assert.match((await post('channels')).error, /no tuned channels/);
});

test('declining on the TV is reported', async (t) => {
  const { until, post } = await start(t, { decline: true });
  await until((s) => s.status === 'declined');
  assert.equal((await post('type', { text: 'x' })).code, 400);
});

test('turning off is noticed', async (t) => {
  const { until, post } = await start(t);
  await until((s) => connected(s) && s.canWake);
  await post('off');
  await until((s) => s.status === 'offline');
});

test('favorites are saved', async (t) => {
  const { until, post, dataDir } = await start(t);
  const favorites = [{ type: 'channel', id: 'ch_1', number: '5-1', name: 'Sports One' }, { type: 'app', id: 'netflix', number: null, name: 'Netflix' }];
  await post('favorites', { favorites });
  await until((s) => s.favorites.length === 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'))).favorites, favorites);
});

test('other websites cannot use the remote', async (t) => {
  const { post, base } = await start(t);
  assert.equal((await post('off', {}, { Origin: 'http://evil.example' })).code, 403);
  assert.equal((await post('off', {}, { 'Content-Type': 'text/plain' })).code, 405);
  const code = await new Promise((r) => http.get(base, { headers: { Host: 'evil.example' } }, (res) => { res.resume(); r(res.statusCode); }));
  assert.equal(code, 403);
  assert.equal((await fetch(`${base}/..%2fserver.js`)).status, 404);
});

test('address checks and discovery replies', () => {
  for (const h of ['192.168.1.20', '10.0.0.4', '172.20.1.1']) assert.ok(isPrivateAddress(h));
  for (const h of ['8.8.8.8', '172.32.0.1', 'lg.example', undefined, '']) assert.ok(!isPrivateAddress(h));
  const reply = 'HTTP/1.1 200 OK\r\nST: urn:lge-com:service:webos-second-screen:1\r\nDLNADeviceName.lge.com: %5bLG%5d%20webOS%20TV\r\n\r\n';
  assert.equal(parseReply(reply).name, '[LG] webOS TV');
  assert.equal(parseReply('HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\n\r\n'), null);
});
