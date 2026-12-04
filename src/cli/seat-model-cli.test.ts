// SEAT-MODEL-DESIRED — the CLI and the nexus API door over the same world ledger (literal expectations · rule 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSeatModelCommand } from './seat-model-cli.js';
import { handleSeatModelGet, handleSeatModelPost } from '../nexus/api/seat-model-api.js';
import { readSeatModelView } from '../seat/seat-model-desired.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), 'seat-model-cli-')); dirs.push(d); return d; };

async function cli(root: string, seat: string, model: string | undefined, caller: string | null, reason?: string) {
  const lines: string[] = []; let code = 0; const wakes: unknown[] = [];
  await runSeatModelCommand(seat, model, reason ? { reason } : {}, {
    stateRoot: root, out: (l) => lines.push(l), setExitCode: (c) => { code = c; }, caller: () => caller,
    wake: async (s, sel, by) => { wakes.push({ s, sel, by }); return 'applied now (seat idle)'; },
  });
  return { lines, code, wakes };
}

test('eln seat model OP claude:claude-opus-5-5 writes desired as OP, wakes the live seat, and shows pending until it reports', async () => {
  const root = fresh();
  const set = await cli(root, 'op', 'claude:claude-opus-5-5', 'CLAUDE-OP', 'ACP Claude trial');
  expect(set.code).toBe(0);
  expect(set.lines).toContain('world actor OP registered (kind=seat role=op)');
  expect(set.lines.some((l) => l.startsWith('OP desired model = claude:claude-opus-5-5 (acp:claude · subscription) · rev 1 · by OP · ACP Claude trial'))).toBe(true);
  expect(set.wakes).toEqual([{ s: 'OP', sel: { provider: 'auto', model: 'claude:claude-opus-5-5' }, by: 'CLAUDE-OP' }]);
  const show = await cli(root, 'OP', undefined, 'OP');
  expect(show.lines[0]).toBe('OP model');
  expect(show.lines[3]).toBe('  state     pending');
});

test('a person at a plain terminal writes as KING (no wake) · another seat is refused · an unknown id is refused with exit 1', async () => {
  const root = fresh();
  const king = await cli(root, 'TC', 'terra', null);
  expect(king.code).toBe(0);
  expect(king.wakes).toEqual([]);
  expect(readSeatModelView(root, 'TC').desired).toMatchObject({ model: 'gpt-6.1-terra', provider: 'openai-codex', writtenBy: 'KING' });
  const hand = await cli(root, 'TC', 'sol', 'HAND-03');
  expect(hand.code).toBe(1);
  expect(hand.lines).toEqual(["seat model: HAND-03 may not set a seat's model — OP, GUARDIAN or KING only"]);
  const bad = await cli(root, 'TC', 'gpt-9-imaginary', 'OP');
  expect(bad.code).toBe(1);
  expect(bad.lines[0]!.startsWith('seat model refused (unknown-model): "gpt-9-imaginary" is not in the LLM catalog')).toBe(true);
  expect(readSeatModelView(root, 'TC').desired?.revision).toBe(1);
});

test('nexus API: POST writes as KING (201) · GET shows the row · bad body / unknown id → 400', async () => {
  const root = fresh();
  const deps = { stateRoot: () => root };
  const post = (body: unknown) => handleSeatModelPost(new Request('http://x/v1/ops/world/seat-model', { method: 'POST', body: JSON.stringify(body) }), deps);
  const ok = await post({ seat: 'OP', model: 'claude:claude-opus-5-5', reason: 'from the PWA' });
  expect(ok.status).toBe(201);
  expect(await ok.json()).toMatchObject({ ok: true, seat: 'OP', desired: { model: 'claude:claude-opus-5-5', provider: 'acp:claude', writtenBy: 'KING', reason: 'from the PWA' } });
  const got = handleSeatModelGet(new URL('http://x/v1/ops/world/seat-model?seat=op'), deps);
  expect(await got.json()).toMatchObject({ seat: 'OP', state: 'pending', desired: { model: 'claude:claude-opus-5-5', revision: 1 } });
  expect((await post({ seat: 'OP' })).status).toBe(400);
  const unknown = await post({ seat: 'OP', model: 'claude:nope-1' });
  expect(unknown.status).toBe(400);
  expect(((await unknown.json()) as { error: string }).error).toBe('unknown-model');
  expect(handleSeatModelGet(new URL('http://x/v1/ops/world/seat-model?seat=1bad'), deps).status).toBe(400);
});
