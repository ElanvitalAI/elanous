// Done-when: on a host that has no room for a type check a capsule only commits, HQ makes the push, and the pregate checks types elsewhere.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { checkShipHead, installCapsulePush } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

/** A real checkout whose type check always answers «no slot» (or whose ratchet is red): who gets through, the hand-over or a push? */
function handOver(root: string, env: Readonly<Record<string, string>>, ratchet: 'green' | 'red') {
  const cwd = join(root, 'tree'), remote = join(root, 'origin.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(join(cwd, 'scripts'), { recursive: true });
  git('init', '-qb', 'main'); git('init', '-q', '--bare', remote); git('remote', 'add', 'origin', remote);
  git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `console.error('no-free-slot'); process.exit(1);`);
  writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), `process.exit(${ratchet === 'red' ? 1 : 0});`);
  mkdirSync(join(cwd, 'scripts/ratchets')); mkdirSync(join(cwd, 'test'));
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(cwd, f), `import { test } from 'bun:test'; test('ok', () => {});`);
  git('add', '-A'); git('commit', '-qm', 'base'); git('push', '-q', 'origin', 'main');
  const hooks = installCapsulePush(cwd)!;
  writeFileSync(join(cwd, 'change.ts'), 'export const x = 1;'); git('add', '-A'); git('commit', '-qm', 'work');
  const saved = { ...process.env };
  try {
    Object.assign(process.env, env);
    let handed = true;
    try { checkShipHead(cwd, hooks, git('rev-parse', 'HEAD')); } catch { handed = false; }
    return { handed, pushed: spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/own'], { cwd }).status === 0 };
  } finally { for (const k of Object.keys(env)) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-REMOTE-TYPECHECK',
  title: 'A host without type-check room commits only; HQ pushes once and a gate host checks types',
  async run(ctx) {
    const at = new Date('2026-12-22T00:00:00.000Z'), p = loadFleetConductorPolicy(), launched: Record<string, { ships: boolean; checks: boolean; pushes: boolean }> = {};
    // The text the conductor writes for a build cell, so a changed template cannot leave the rewrite behind.
    const template = readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8').split('\n').map(l => l.trim())
      .filter(l => /^(?:- Before every push|\d+\. Commit `feat)/.test(l)).join('\n');
    const sent: Record<string, Record<string, string>> = {}, shipped: string[] = [], queued: Record<string, string> = {};
    for (const [host, slot, github] of [['no-room', false, true], ['room', true, true], ['unmeasured', undefined, undefined], ['no-github', true, false]] as const) {
      const dir = join(ctx.universeRoot, host, 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const goal = { id: host, title: host, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
        at: at.toISOString(), attempts: 0, triedHosts: [], goal: template, files: ['docs/a.md', 'src/ux-sim/part.test.ts'] } as unknown as GoalRow;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [host]: goal }, batches: {}, pregates: {} }));
      const ports = { hosts: () => [host], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), typecheckSlot: () => slot, githubLogin: () => github,
        accountPin: () => ({ account: null, why: 'synthetic' }), mail: () => true,
        launch: (_host, _batch, goals, env) => { sent[host] = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('ELANOUS_CAPSULE_') && k !== 'ELANOUS_CAPSULE_PROD_DISPATCH')); const g = goals[0]!; launched[host] = { ships: env.ELANOUS_CAPSULE_SHIP === 'hq', checks: g.goal.includes('ci-typecheck-changed'), pushes: g.goal.includes('git push -u origin') }; return { ok: true, detail: 'synthetic' }; },
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: host, state: 'done', body: 'child-harness', summary: `CAPSULE_SHIP ${host} branch=canary/${host} head=${'a'.repeat(40)}` }] }),
        shipToHq: input => { shipped.push(`${input.host}:${input.branch}`); return { ok: true, pr: 7, head: 'b'.repeat(40) }; },
      } satisfies Partial<ConductorPorts>;
      const d = { dir, runId: 'typecheck', now: at, ports: ports as unknown as ConductorPorts, policy: { ...p, yield: { ...p.yield, subagentShare: 0 } } } as ConductorDeps;
      nodePlace(d);
      if (slot === false || github === false) {
        const later = { ...d, now: new Date(+at + 60_000) }; nodeHarvest(later); await nodeShipRound(later);
        const l = readLedger(d); queued[host] = `${l.goals[host]!.status}/${Object.values(l.pregates).map(r => r.pr).join()}`;
      }
    }
    const delivery = { noRoom: handOver(join(ctx.universeRoot, 'd1'), sent['no-room']!, 'green'), noRoomRedRule: handOver(join(ctx.universeRoot, 'd2'), sent['no-room']!, 'red'),
      room: handOver(join(ctx.universeRoot, 'd3'), sent['room']!, 'green') };
    const got = { launched, shipped, queued, delivery };
    const want = { launched: { 'no-room': { ships: true, checks: false, pushes: false }, room: { ships: false, checks: true, pushes: true }, unmeasured: { ships: false, checks: true, pushes: true }, 'no-github': { ships: true, checks: true, pushes: false } },
      shipped: ['no-room:canary/no-room', 'no-github:canary/no-github'], queued: { 'no-room': 'done/7', 'no-github': 'done/7' },
      delivery: { noRoom: { handed: true, pushed: false }, noRoomRedRule: { handed: false, pushed: false }, room: { handed: false, pushed: false } } };
    ctx.recorder.event('remote-typecheck', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'the host without type-check room did not hand its commit to HQ', diff: JSON.stringify({ got, want, template }) };
  },
}];
