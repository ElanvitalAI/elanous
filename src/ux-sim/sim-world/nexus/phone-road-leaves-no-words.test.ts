import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './phone-road-leaves-no-words.js';
import { shareWorld } from './share-needs-the-key.js';
import { findPhoneWords } from '../../../nexus/phone-doors.js';

const repo = resolve(import.meta.dir, '../../../..');

test('the phone scene rejects a new unlisted Swift route and accepts the normal inventory', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-road-scene-'));
  const source = join(repo, 'apps/ios/PhoneRoadInventoryRegression.swift');
  const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  let created = false;
  try {
    writeFileSync(source, 'let path = "/v1/phone-inventory-regression"\n', { flag: 'wx' });
    created = true;
    const missing = await simWorldScenarios[0]!.run(ctx);
    expect(missing).toEqual({ ok: false, diff: '/v1/phone-inventory-regression in apps/ios/PhoneRoadInventoryRegression.swift: expected listed phone route, actual unlisted' });
    rmSync(source);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (created) rmSync(source, { force: true });
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);

test('accepted rule and event words stay in their own store and remain detectable in logs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-road-accepted-'));
  const world = await shareWorld(root);
  try {
    const owner = (body: object) => fetch(`${world.own}/v1/event-rules`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}` }, body: JSON.stringify(body),
    });
    const made = await owner({ do: 'add', rule: { name: 'acceptedrulemarker', trigger: 'phone', fields: ['message'], action: 'notify' } });
    expect(made.status).toBe(200);
    const { key, rule } = await made.json() as { key: string; rule: { id: string } };
    expect((await owner({ do: 'try', id: rule.id })).status).toBe(200);
    expect((await owner({ do: 'on', id: rule.id })).status).toBe(200);
    expect((await fetch(`${world.own}/v1/event-rules/in`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}`, 'x-event-key': key },
      body: JSON.stringify({ message: 'acceptedeventmarker' }),
    })).status).toBe(202);
    const markers = [
      { door: 'rule', word: 'acceptedrulemarker', allowedFiles: ['nexus/event-rules/event-rules.sqlite', 'nexus/event-rules/event-rules.sqlite-wal'] },
      { door: 'event', word: 'acceptedeventmarker', allowedFiles: ['nexus/event-rules/event-rules.sqlite', 'nexus/event-rules/event-rules.sqlite-wal'] },
    ];
    expect(findPhoneWords(root, markers)).toEqual([]);
    writeFileSync(join(root, 'leak.log'), 'acceptedrulemarker acceptedeventmarker');
    expect(findPhoneWords(root, markers)).toEqual([{ door: 'rule', file: 'leak.log' }, { door: 'event', file: 'leak.log' }]);
  } finally {
    world.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // source: #64532

test('an event ID is deduplicated without retaining the supplied header', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-road-event-id-'));
  const world = await shareWorld(root);
  const marker = 'eventidprivacymarker';
  try {
    const owner = (body: object) => fetch(`${world.own}/v1/event-rules`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}` }, body: JSON.stringify(body),
    });
    const made = await owner({ do: 'add', rule: { name: 'test rule', trigger: 'phone', fields: ['message'], action: 'notify' } });
    expect(made.status).toBe(200);
    const { key, rule } = await made.json() as { key: string; rule: { id: string } };
    expect((await owner({ do: 'try', id: rule.id })).status).toBe(200);
    expect((await owner({ do: 'on', id: rule.id })).status).toBe(200);
    const send = () => fetch(`${world.own}/v1/event-rules/in`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}`, 'x-event-key': key, 'x-event-id': marker },
      body: JSON.stringify({ message: 'test value', at: '2000-01-01T00:00:00Z' }),
    });
    expect((await send()).status).toBe(202);
    expect((await send()).status).toBe(200);
    expect(findPhoneWords(root, [{ door: 'event ID', word: marker }])).toEqual([]);
  } finally {
    world.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('an off rule refuses an event without retaining the refused message', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-road-off-'));
  const world = await shareWorld(root);
  const marker = 'offruleprivacymarker';
  try {
    const made = await fetch(`${world.own}/v1/event-rules`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}` },
      body: JSON.stringify({ do: 'add', rule: { name: 'test rule', trigger: 'phone', fields: ['message'], action: 'notify' } }),
    });
    expect(made.status).toBe(200);
    const { key } = await made.json() as { key: string };
    const refused = await fetch(`${world.own}/v1/event-rules/in`, {
      method: 'POST', headers: { authorization: `Bearer ${world.key}`, 'x-event-key': key },
      body: JSON.stringify({ message: marker }),
    });
    expect(refused.status).toBe(409);
    expect(findPhoneWords(root, [{ door: 'off event', word: marker }])).toEqual([]);
  } finally {
    world.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
