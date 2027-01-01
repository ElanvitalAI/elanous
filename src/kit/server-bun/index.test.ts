import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test } from 'bun:test';
import { keptBun, moveServerBun, serverBunPolicy, serverBunShell } from './index.js';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A machine on 1.0.0 with 2.0.0 beside it. `starts` = whether elanous starts with 2.0.0. */
function machine(o: { starts?: boolean; altered?: boolean; version?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'server-bun-')); made.push(home);
  const root = join(home, 'package'), live = join(home, '.bun/bin/bun');
  const file = (v: string, starts: boolean) => `#!/bin/sh\n[ "$1" = --version ] && { echo ${v}; exit 0; }\nexit ${starts ? 0 : 1}\n`;
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); chmodSync(path, 0o755); };
  const v1 = file('1.0.0', true), v2 = file('2.0.0', o.starts ?? true), sum = (t: string) => createHash('sha256').update(t).digest('hex');
  put(live, v1); put(keptBun(home, '2.0.0'), o.altered ? `${v2}# altered\n` : v2);
  const plat = `${process.platform}-${process.arch}`;
  mkdirSync(join(root, 'graphs/policies'), { recursive: true });
  const pin = (version: string) => writeFileSync(join(root, 'graphs/policies/server-bun.yaml'), `version: ${version}\ncheck: none\nsha256:\n  1.0.0: { ${plat}: ${sum(v1)} }\n  2.0.0: { ${plat}: ${sum(v2)} }\n`);
  pin(o.version ?? '2.0.0');
  return { home, live, pin, move: () => moveServerBun(root, { home, stateRoot: join(home, 'state') }), now: () => readFileSync(live, 'utf8'), v1, v2 };
}

test('the pinned Bun takes the live place, the one in use is kept, and undo puts it back', () => {
  const m = machine(), moved = m.move();
  expect([moved.outcome, moved.said]).toEqual(['moved', 'server bun: 1.0.0 → 2.0.0']);
  expect(m.now()).toBe(m.v2);
  expect(readFileSync(keptBun(m.home, '1.0.0'), 'utf8')).toBe(m.v1);
  expect(m.move()).toMatchObject({ outcome: 'kept', said: 'server bun: 2.0.0 already' });
  expect(moved.undo()).toBe(true);
  expect(m.now()).toBe(m.v1);
});

test('going back is the same step with the earlier version', () => {
  const m = machine(); m.move(); m.pin('1.0.0');
  expect(m.move().outcome).toBe('moved');
  expect(m.now()).toBe(m.v1);
});

test('an altered file, or one elanous does not start with, is never used', () => {
  const altered = machine({ altered: true }), broken = machine({ starts: false });
  expect(altered.move().said).toContain('is not the official file');
  expect(broken.move().said).toContain('elanous does not start with 2.0.0');
  for (const m of [altered, broken]) expect(m.now()).toBe(m.v1);
});

test('our machines and the customers have their own pin, and both versions have sums', () => {
  const policy = serverBunPolicy(undefined, join(tmpdir(), 'no-such-state'));
  const customer = readFileSync(join(import.meta.dir, '../../../.bun-version'), 'utf8').trim();
  for (const v of [policy.version, policy.check!, customer]) for (const p of ['linux-x64', 'linux-arm64', 'darwin-arm64']) expect(policy.sums(v, p)).toMatch(/^[0-9a-f]{64}$/u);
  expect(existsSync(join(import.meta.dir, 'index.ts'))).toBe(true);
});

/** The command for another host, on a machine whose `curl` and `unzip` bring `brings`. */
function shell(m: ReturnType<typeof machine>, want: string, brings: string) {
  const bin = join(m.home, 'tools');
  mkdirSync(bin, { recursive: true });
  const tool = (name: string, text: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${text}`, { mode: 0o755 });
  writeFileSync(join(m.home, 'brought'), brings, { mode: 0o755 });
  tool('curl', 'echo asked >> "$HOME/asked"\n');
  tool('unzip', 'for n in bun-linux-x64 bun-linux-aarch64 bun-darwin-aarch64; do mkdir -p "$4/$n"; cp "$HOME/brought" "$4/$n/bun"; done\n');
  const script = serverBunShell({ ...serverBunPolicy(), version: '2.0.0', sums: () => createHash('sha256').update(want).digest('hex') });
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', cwd: m.home, env: { HOME: m.home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` } });
  return { ok: r.status === 0, said: r.stdout.trim(), asked: existsSync(join(m.home, 'asked')) };
}

test('another host gets the pinned Bun with nothing there but its old one: no checkout, no file of ours', () => {
  const m = machine();
  rmSync(dirname(keptBun(m.home, '2.0.0')), { recursive: true }); rmSync(join(m.home, 'package'), { recursive: true });
  expect(shell(m, m.v2, m.v2)).toEqual({ ok: true, said: 'server bun: 1.0.0 -> 2.0.0', asked: true });
  expect([m.now(), readFileSync(keptBun(m.home, '1.0.0'), 'utf8')]).toEqual([m.v2, m.v1]);
  rmSync(join(m.home, 'asked'));
  expect(shell(m, m.v2, m.v2)).toEqual({ ok: true, said: '', asked: false });
});

test('another host keeps its Bun when the file is not the official one', () => {
  const m = machine();
  rmSync(dirname(keptBun(m.home, '2.0.0')), { recursive: true });
  expect(shell(m, m.v2, `${m.v2}# altered\n`)).toEqual({ ok: false, said: 'server bun: not the official file', asked: true });
  expect(m.now()).toBe(m.v1);
});
