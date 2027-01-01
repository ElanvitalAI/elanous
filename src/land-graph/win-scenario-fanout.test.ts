import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fanout, fanoutCard, resolveSentence, sceneRegistry, writeBundle } from './win-scenario-fanout.js';
import { eligibleWinHosts, runScenario } from './win-scenario-runner.js';
import { replay as baseReplay } from '../ux-sim/sim-world/desktop/rtcu-real-machine-spike.js';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../cli/land-graph-cli.js';

// Parallel targets need distinct world identities, not the replay's shared host.
const replay: typeof baseReplay = (...args) => {
  const input = baseReplay(...args);
  return { ...input, hosts: input.hosts.map(host => ({ ...host, host: `${host.host}-${args[1]}` })),
    transport: (alias, dir) => input.transport(alias.slice(0, -String(args[1]).length - 1), dir) };
};

// RTCU-FANOUT-ONE-SENTENCE — scene registry door · sentence → scene · parallel targets → one bundle card.
test('the registry door: every win-scenarios/<name>.yaml is a scene · a sentence picks it by its says: phrase (model 0)', () => {
  const reg = sceneRegistry();
  expect(reg.map(r => r.scene)).toContain('first-run-no-wsl');
  expect(resolveSentence('Windows 기기들에서 첫 실행 확인해 줘').scene).toBe('first-run-no-wsl');
  expect(() => resolveSentence('주식 사 줘')).toThrow('no registered scene');
  const two = [{ scene: 'a', says: ['a', '설치'] }, { scene: 'b', says: ['b', '설치'] }];
  expect(() => resolveSentence('설치 해 줘', two)).toThrow('ambiguous');
  expect(resolveSentence('업데이트 설치 해 줘', [...two, { scene: 'c', says: ['c', '업데이트 설치'] }]).scene).toBe('c');
});

test('ledger choice is one rule: tag ⊕ role ⊕ healthy ⊕ registry ready · never HQ', () => {
  const h = (host: string, x: Record<string, unknown> = {}) => ({ host, tags: ['os:windows', 'role:win-test'], roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy', ...x }) as never;
  expect(eligibleWinHosts([h('w1'), h('w2', { registryHealth: 'down' }), h('w3', { health: 'unhealthy' }), h('w4', { hq: true }), h('w5', { tags: ['os:windows'] }), h('w6')])).toEqual(['w1', 'w6']);
});

test('fan-out runs targets in parallel · a throw is a fail row · a VM that did not revert fails the bundle and leads the card', async () => {
  // parallel = both runs are in flight together: each waits for the other to start (a serial fan-out would never get past the first)
  let started = 0; let release!: () => void; const both = new Promise<void>(r => { release = r; });
  const slow = (v: unknown) => async () => { if (++started === 2) release(); await both; return v as Record<string, unknown>; };
  const out = await fanout([
    { target: 'w1', kind: 'ledger', run: slow({ result: 'pass', summary: ['install pass aa 1ms', 'doctor pass bb 2ms'], lastFrame: 'x/doctor.png' }) },
    { target: 'prl:vm@mac', kind: 'prl', run: slow({ value: { result: 'pass', summary: ['install pass aa 1ms'] }, restore: { ok: false, state: 'running' } }) },
    { target: 'w2', kind: 'ledger', run: () => Promise.reject(Error('ssh')) },
  ]);
  expect(out.result).toBe('fail');
  expect(out.rows.map(r => [r.target, r.result])).toEqual([['w1', 'pass'], ['prl:vm@mac', 'not-restored'], ['w2', 'fail']]);
  const card = fanoutCard({ sentence: '첫 실행', scene: 'first-run-no-wsl', pr: 1, head: 'a'.repeat(40), result: out.result, rows: out.rows, at: '2026-12-17T05:00:00Z' });
  const body = card.split('\n').filter(l => l.startsWith('| ') && !l.startsWith('| 대상'));
  expect(body[0]).toContain('되돌림 실패(running)');
  expect(body.at(-1)).toContain('w1 | ✅ pass | 2/2 단계');
  await expect(fanout([])).rejects.toThrow('no eligible target');
  const dir = mkdtempSync(join(tmpdir(), 'fanout-'));
  try {
    const w = writeBundle(dir, { scene: 's', pr: 1, head: 'a'.repeat(40), result: out.result, rows: out.rows, at: '2026-12-17T05:00:00Z' });
    expect(JSON.parse(readFileSync(join(w.dir, 'bundle.json'), 'utf8')).rows).toHaveLength(3);
    expect(readFileSync(join(w.dir, 'card.md'), 'utf8')).toBe(w.card);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// r1 m1 · m2 — a VM whose run failed AND whose revert failed shows both; a failed target's row names its failed step ⊕ receipt log.
test('run failure ⊕ revert failure stay together · the failed row names the failing step and the receipt log (real runScenario output)', async () => {
  const sha = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
  // #47369 (WIN-INSTALL-PROBE-WAIT): a launch passes only with its install probe — the replay rows carry one.
  const ok = (id: string) => JSON.stringify({ id, result: 'pass', ms: 17, sha256: sha, rc: 0, uia: { type: 'Window', name: 'x' }, last_line: 'x', ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 12 } } : {}) });
  const lines = [ok('install'), ok('first-window'), JSON.stringify({ id: 'no-wsl', ms: 31, result: 'fail', sha256: sha })];
  const root = mkdtempSync(join(tmpdir(), 'fanout-run-'));
  try {
    const out = await fanout([
      { target: 'w1', kind: 'ledger', run: () => runScenario(replay(root, 21, lines)) as Promise<Record<string, unknown>> },
      { target: 'prl:vm@mac', kind: 'prl', run: async () => ({ value: await runScenario(replay(root, 22, lines)), restore: { ok: false, state: 'restoring' } }) },
      { target: 'prl:vm2@mac', kind: 'prl', run: async () => ({ error: 'resume', restore: { ok: false, state: 'suspending' } }) },
    ]);
    expect(out.result).toBe('fail');
    const [w1, vm, vm2] = out.rows;
    expect(w1).toMatchObject({ result: 'fail', reason: 'fail', failedStep: 'no-wsl', log: expect.stringMatching(/^21[\\/]a{40}[\\/].+[\\/]steps\.json$/) }); // path.join: '\\' on Windows
    expect(vm).toMatchObject({ result: 'not-restored', run: 'fail', reason: 'fail', failedStep: 'no-wsl', restore: { ok: false, state: 'restoring' } });
    expect(vm2).toMatchObject({ result: 'not-restored', run: 'fail', reason: 'resume', restore: { ok: false, state: 'suspending' } });
    const bundle = { scene: 'first-run-no-wsl', pr: 21, head: 'a'.repeat(40), result: out.result, rows: out.rows, at: '2026-12-17T05:00:00Z' };
    const body = fanoutCard(bundle).split('\n').filter(l => l.startsWith('| ') && !l.startsWith('| 대상'));
    expect(body[0]).toContain('prl:vm@mac | ❌ not-restored');
    expect(body[0]).toContain('실행 fail: fail · 되돌림 실패(restoring)');
    expect(body[0]).toContain('실패 단계 no-wsl | 영수 #22@');
    expect(body[0]).toContain(` · ${vm!.log} | `);
    expect(body[1]).toContain('prl:vm2@mac | ❌ not-restored | - | 실행 fail: resume · 되돌림 실패(suspending) | 실패 단계 resume');
    expect(body[2]).toContain('w1 | ❌ fail | 2/3 단계 | fail | 실패 단계 no-wsl | 영수 #21@');
    expect(body[2]).toContain(` · ${w1!.log} | `);
    const w = writeBundle(root, bundle);
    const rows = JSON.parse(readFileSync(join(w.dir, 'bundle.json'), 'utf8')).rows;
    expect(rows[1]).toMatchObject({ result: 'not-restored', run: 'fail', reason: 'fail', failedStep: 'no-wsl' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// r1b m1 — the card carries each target's receipt row and, for a failed target, every step line (real runScenario output · pass ⊕ mid-step fail).
test('card: failed target shows its receipt row and each step line · every target lists its steps', async () => {
  const sha = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
  const step = (id: string, result = 'pass') => JSON.stringify({ id, result, ms: 17, sha256: sha, ...(result === 'pass' ? { rc: 0, uia: { type: 'Window', name: 'x' }, last_line: 'x', ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 12 } } : {}) } : {}) });
  const all = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'];
  const root = mkdtempSync(join(tmpdir(), 'fanout-card-'));
  try {
    const out = await fanout([
      { target: 'ok-host', kind: 'ledger', run: () => runScenario(replay(root, 31, all.map(id => step(id)))) as Promise<Record<string, unknown>> },
      { target: 'bad-host', kind: 'ledger', run: () => runScenario(replay(root, 32, [step('install'), step('first-window'), step('no-wsl', 'fail')])) as Promise<Record<string, unknown>> },
    ]);
    const [, bad] = out.rows;
    const rec = bad!.receipt as { pr: number; head: string; at: string; logSha256: string };
    expect(rec).toMatchObject({ pr: 32, result: 'fail' });
    const card = fanoutCard({ scene: 'first-run-no-wsl', pr: 32, head: 'a'.repeat(40), result: out.result, rows: out.rows, at: '2026-12-17T06:00:00Z' });
    const badLine = card.split('\n').find(l => l.startsWith('| bad-host'))!;
    expect(badLine).toContain(`영수 #32@${rec.head.slice(0, 12)} ${rec.at} · log ${rec.logSha256.slice(0, 12)} · ${bad!.log}`);
    const section = card.slice(card.indexOf('## bad-host — 단계'), card.indexOf('## ok-host — 단계'));
    for (const s of bad!.summary as string[]) expect(section).toContain(`- ${s}`);
    expect(section).toContain('- no-wsl fail');
    expect(card.split('\n').find(l => l.startsWith('| ok-host'))).toContain('5/5 단계');
    // the passed target lists its five step lines too, after the failed one
    const [okRow] = out.rows;
    const okSection = card.slice(card.indexOf('## ok-host — 단계'));
    expect(card.indexOf('## bad-host — 단계')).toBeLessThan(card.indexOf('## ok-host — 단계'));
    expect((okRow!.summary as string[]).length).toBe(all.length);
    for (const s of okRow!.summary as string[]) expect(okSection).toContain(`- ${s}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('fanout applies the office policy limit to a larger batch', async () => {
  let active = 0;
  let maximum = 0;
  let release!: () => void;
  const twoStarted = new Promise<void>(resolve => { release = resolve; });
  const targets = ['one', 'two', 'three', 'four'].map(target => ({
    target, kind: 'ledger' as const,
    run: async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      if (active === 2) release();
      await twoStarted;
      await new Promise<void>(resolve => setTimeout(resolve, 1));
      active -= 1;
      return { result: 'pass' };
    },
  }));
  const out = await fanout(targets);
  expect(maximum).toBe(2);
  expect(out.result).toBe('pass');
  expect(out.rows.map(row => [row.target, row.result])).toEqual([['one', 'pass'], ['two', 'pass'], ['three', 'pass'], ['four', 'pass']]);
});

test('fanout keeps a returned target error on the row', async () => {
  const out = await fanout([{ target: 'w1', kind: 'ledger', run: async () => ({ result: 'fail', error: 'already held' }) }]);
  expect(out.result).toBe('fail');
  expect(out.rows[0]).toMatchObject({ result: 'fail', error: 'already held' });
});

// r1 should ② — the fan-out dry-run refuses the inputs a real run would refuse (no ledger read · no receipt written).
test('fanout --dry-run validates PR · head · scene before planning', async () => {
  const bad = [['0', 'a'.repeat(40), 'first-run-no-wsl'], ['5', 'abc', 'first-run-no-wsl'], ['5', 'a'.repeat(40), 'no-such-scene']];
  for (const [pr, head, scene] of bad) {
    const land = new Command('land'); const out: string[] = [];
    registerWinReceiptCommands(land, { root: tmpdir(), repo: tmpdir() }, j => out.push(j));
    const prev = process.exitCode;
    await land.parseAsync(['win-receipt', 'fanout', pr!, '--head', head!, '--scenario', scene!, '--no-ledger', '--dry-run'], { from: 'user' });
    expect([pr, out, process.exitCode]).toEqual([pr, [], 1]);
    process.exitCode = prev ?? 0;
  }
});
