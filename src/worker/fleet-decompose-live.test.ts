import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideFence } from '../hq/lease.js';
import { resolveFacts } from '../kit/resource-facts/facts.js';
import { hqHosts } from '../kit/resource-facts/route.js';
import { runSmallfix43663Proof } from '../ux-sim/sim-world/supervisors/GOAL-SMALLFIX-1219-43663-PROOF.js';
import { simWorldScenarios as tcMail403039Scenarios } from '../ux-sim/sim-world/supervisors/TC-MAIL-403039.js';
import { registerOffHqScene } from '../ux-sim/sim-world/worker/fleet-decompose.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { liveFleetDecomposePorts } from './fleet-decompose-live.js';
import { loadFleetDecomposePolicy, type DecomposeGoal, type SubCell } from './fleet-decompose.js';

const PARENT_GOAL: DecomposeGoal = {
  id: 'g1',
  cellId: 'ENT-LEDGER-UNIFY',
  goal: 'ENT-LEDGER-UNIFY — unify ledger\n\nDone-when (cell): one ledger',
};

const SUB_CELL: SubCell = {
  id: 'ENT-LEDGER-UNIFY-1',
  title: 'ENT-LEDGER-UNIFY-1 step',
  files: ['src/ent/orgs.ts'],
  doneWhen: 'bun test src/ent/orgs.test.ts passes',
  dependsOn: [],
  sim: 'eln sim new enterprise/ENT-LEDGER-UNIFY-1 --cell ENT-LEDGER-UNIFY-1 --title "step"',
};

function makeSimContext(scenarioId: string): { ctx: SimWorldScenarioContext; events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> } {
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  const ctx: SimWorldScenarioContext = {
    world: 'supervisors',
    scenarioId,
    seed: 1,
    engine: 'graph',
    universeRoot: tmpdir(),
    random: () => 0.25,
    device: () => { throw new Error('no devices'); },
    readProduct: () => { throw new Error('unexpected product read'); },
    recorder: {
      event: (kind, data) => { events.push({ kind, data }); },
      step: () => {},
      seam: () => {},
      onNodeEntry: () => {},
      onProgress: () => {},
      nodeLifecycle: () => {},
      wrapSeams: (seams) => seams,
      wrapClaimStore: (store) => store,
      finalize: () => ({ ok: true, dir: tmpdir() }),
    },
  };
  return { ctx, events };
}

describe('fleet-decompose-live no-lease HQ relay routing', () => {
  test('relays to the unique HQ in world facts when fence returns no-lease without holder', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-test-'));
    const calls: Array<{ argv: string[]; stdin?: string }> = [];
    const fence = decideFence({ me: 'synthetic-worker', now: 1, local: {}, record: null });
    expect(fence).toEqual({ run: false, reason: 'no-lease' });
    const facts = resolveFacts({ actors: [], policy: { hosts: { 'synthetic-hq': { hq: true } } }, hqHost: null });
    try {
      const ports = await liveFleetDecomposePorts({
        policy: loadFleetDecomposePolicy(),
        repo,
        eln: ['fake-local-eln'],
        ledgerPorts: {
          fence: () => fence,
          hqHosts: () => hqHosts(facts),
          run: async (argv, stdin) => {
            calls.push({ argv: [...argv], stdin });
            return { ok: true, out: 'Added to HQ ledger' };
          },
        },
      });
      const res = await ports.register(SUB_CELL, PARENT_GOAL, { subcells: [SUB_CELL] });
      expect(res.ok).toBe(true);
      expect(calls.length).toBe(1);
      expect(calls[0]!.argv[0]).toBe('ssh');
      expect(calls[0]!.argv[3]).toBe('synthetic-hq');
      expect(calls[0]!.argv[4]).toContain("'--contract' '-'");
      expect(JSON.parse(calls[0]!.stdin ?? '{}').core[0].proof.ref).toBe('enterprise/ENT-LEDGER-UNIFY-1');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('refuses registration without running local CLI when no-lease has 0 or multiple HQs', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-test-'));
    const fence = decideFence({ me: 'synthetic-worker', now: 1, local: {}, record: null });
    try {
      for (const [label, hosts, expectedCount] of [
        ['zero', { 'worker-only': { hq: false } }, 0],
        ['multiple', { 'hq-a': { hq: true }, 'hq-b': { hq: true } }, 2],
      ] as const) {
        const calls: string[][] = [];
        const facts = resolveFacts({ actors: [], policy: { hosts }, hqHost: null });
        const ports = await liveFleetDecomposePorts({
          policy: loadFleetDecomposePolicy(),
          repo,
          eln: ['fake-local-eln'],
          ledgerPorts: {
            fence: () => fence,
            hqHosts: () => hqHosts(facts),
            run: async (argv) => {
              calls.push([...argv]);
              return { ok: true, out: 'should not run' };
            },
          },
        });
        const res = await ports.register(SUB_CELL, PARENT_GOAL, { subcells: [SUB_CELL] });
        expect(res.ok, label).toBe(false);
        expect(res.detail, label).toContain(`found ${expectedCount}`);
        expect(calls, label).toEqual([]);
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('preserves local execution when fence.run is true and explicit holder relay when holder is present', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-test-'));
    const calls: string[][] = [];
    let hqFactsLookups = 0;
    try {
      const localPorts = await liveFleetDecomposePorts({
        policy: loadFleetDecomposePolicy(),
        repo,
        eln: ['fake-local-eln'],
        ledgerPorts: {
          fence: () => ({ run: true, reason: 'holder', holder: 'synthetic-hq', generation: 1 }),
          hqHosts: () => { hqFactsLookups++; return []; },
          run: async (argv) => { calls.push([...argv]); return { ok: true, out: 'Added locally' }; },
        },
      });
      const rLocal = await localPorts.register(SUB_CELL, PARENT_GOAL, { subcells: [SUB_CELL] });

      const holderPorts = await liveFleetDecomposePorts({
        policy: loadFleetDecomposePolicy(),
        repo,
        eln: ['fake-local-eln'],
        ledgerPorts: {
          fence: () => ({ run: false, reason: 'not-holder', holder: 'lease-hq', generation: 1 }),
          hqHosts: () => { hqFactsLookups++; return []; },
          run: async (argv) => { calls.push([...argv]); return { ok: true, out: 'Added on lease holder' }; },
        },
      });
      const rHolder = await holderPorts.register(SUB_CELL, PARENT_GOAL, { subcells: [SUB_CELL] });

      expect(rLocal.ok).toBe(true);
      expect(calls[0]?.[0]).toBe('fake-local-eln');
      expect(rHolder.ok).toBe(true);
      expect([calls[1]?.[0], calls[1]?.[3]]).toEqual(['ssh', 'lease-hq']);
      expect(hqFactsLookups).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('runs GOAL-SMALLFIX-1219-43663-PROOF proof scene and verifies pack/expect files', async () => {
    const proof = makeSimContext('GOAL-SMALLFIX-1219-43663-PROOF');
    expect(await runSmallfix43663Proof(proof.ctx)).toEqual({ ok: true });
    expect(proof.events).toEqual([{
      kind: 'pr-43663-no-lease-routing',
      data: { singleHq: 'ok', zeroHq: 'aborted', multiHq: 'aborted', preserved: 'ok' },
    }]);

    const packYaml = readFileSync(join(process.cwd(), 'src/ux-sim/worlds/packs/supervisors/GOAL-SMALLFIX-1219-43663-PROOF.yaml'), 'utf8');
    expect(packYaml).toContain('GOAL-SMALLFIX-1219-43663-PROOF');
    const expectJson = JSON.parse(readFileSync(join(process.cwd(), 'src/ux-sim/worlds/expect/supervisors/GOAL-SMALLFIX-1219-43663-PROOF.json'), 'utf8'));
    expect(expectJson.entries['supervisors/GOAL-SMALLFIX-1219-43663-PROOF'].expect).toBe('green');
  }, 30_000);

  test('runs TC-MAIL-403039 proof scene via registerOffHqScene', async () => {
    const tc = makeSimContext('TC-MAIL-403039');
    expect(tcMail403039Scenarios.map((s) => s.id)).toEqual(['TC-MAIL-403039']);
    expect(typeof registerOffHqScene).toBe('function');
    expect(await tcMail403039Scenarios[0]!.run(tc.ctx)).toEqual({ ok: true });
  }, 30_000);

  test('restores batch, hostClaim, and batchArgs on LiveDecomposeOptions and propagates hook results', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-hooks-'));
    const claimKinds: string[] = [];
    const batchCalls: Array<{ argv: readonly string[]; goals: unknown }> = [];
    let released = 0;
    try {
      const ports = await liveFleetDecomposePorts({
        policy: loadFleetDecomposePolicy(),
        repo,
        eln: ['fake-local-eln'],
        batchArgs: ['--repo', repo, '--max-parallel', '1'],
        hostClaim: (kind) => {
          claimKinds.push(kind);
          return { granted: true, why: 'ok', release: () => { released++; } };
        },
        batch: async (argv) => {
          const goalsFile = argv[argv.indexOf('--goals-file') + 1]!;
          batchCalls.push({ argv, goals: JSON.parse(readFileSync(goalsFile, 'utf8')) });
          return {
            ok: true,
            out: JSON.stringify({
              envelopes: [{
                state: 'done',
                summary: `CHILD_RESULT ${SUB_CELL.id} pr=51234 head=abcdef123456`,
              }],
            }),
          };
        },
      });
      const res = await ports.runSubCell(SUB_CELL, 1, PARENT_GOAL, { subcells: [SUB_CELL] });
      expect(claimKinds).toEqual(['decompose-sub']);
      expect(released).toBe(1);
      expect(batchCalls.length).toBe(1);
      expect(batchCalls[0]!.argv.slice(0, 2)).toEqual(['fleet', 'batch']);
      expect(batchCalls[0]!.argv).toContain('--json');
      expect(batchCalls[0]!.argv.slice(-4)).toEqual(['--repo', repo, '--max-parallel', '1']);
      expect((batchCalls[0]!.goals as Array<{ id: string; parent: string }>)[0]?.id).toBe(`${SUB_CELL.id}#1`);
      expect((batchCalls[0]!.goals as Array<{ id: string; parent: string }>)[0]?.parent).toBe('ENT-LEDGER-UNIFY');
      expect(res).toEqual({
        ok: true,
        pr: 51234,
        summary: `CHILD_RESULT ${SUB_CELL.id} pr=51234 head=abcdef123456`,
      });

      const deniedPorts = await liveFleetDecomposePorts({
        policy: { ...loadFleetDecomposePolicy(), fanOut: { ...loadFleetDecomposePolicy().fanOut, noSlotMaxWaitMin: 0, noSlotWaitSec: 0 } },
        repo,
        eln: ['fake-local-eln'],
        hostClaim: () => ({ granted: false, why: 'busy' }),
        batch: async () => {
          throw new Error('batch should not run when hostClaim is denied');
        },
      });
      const denied = await deniedPorts.runSubCell(SUB_CELL, 1, PARENT_GOAL, { subcells: [SUB_CELL] });
      expect(denied).toEqual({
        ok: false,
        pr: null,
        summary: 'no slot on this host: host slot wait over — busy',
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('honors batchArgs-only LiveDecomposeOptions without batch or hostClaim hooks', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-batchargs-'));
    const argvLog = join(repo, 'batch-argv.json');
    let conductorCalls = 0;
    let ledgerCalls = 0;
    const script = [
      'const fs = require("node:fs");',
      'fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));',
      'console.log(JSON.stringify({ envelopes: [{ state: "done", summary: "CHILD_RESULT ENT-LEDGER-UNIFY-1 pr=51235 head=abcdef123456" }] }));',
    ].join(' ');
    try {
      const ports = await liveFleetDecomposePorts({
        policy: { ...loadFleetDecomposePolicy(), fanOut: { ...loadFleetDecomposePolicy().fanOut, noSlotMaxWaitMin: 0, noSlotWaitSec: 0 } },
        repo,
        eln: [process.execPath, '-e', script, argvLog],
        batchArgs: ['--repo', repo, '--max-parallel', '1'],
        conductorRow: async () => {
          conductorCalls++;
          throw new Error('conductorRow must not be called when batchArgs is specified');
        },
        ledger: async () => {
          ledgerCalls++;
          throw new Error('ledger must not be called when batchArgs is specified');
        },
      });
      const res = await ports.runSubCell(SUB_CELL, 1, PARENT_GOAL, { subcells: [SUB_CELL] });
      expect(conductorCalls).toBe(0);
      expect(ledgerCalls).toBe(0);
      if (res.ok) {
        const argv = JSON.parse(readFileSync(argvLog, 'utf8')) as string[];
        expect(argv.slice(0, 2)).toEqual(['fleet', 'batch']);
        expect(argv).toContain('--json');
        expect(argv.slice(-4)).toEqual(['--repo', repo, '--max-parallel', '1']);
        expect(res).toEqual({
          ok: true,
          pr: 51235,
          summary: 'CHILD_RESULT ENT-LEDGER-UNIFY-1 pr=51235 head=abcdef123456',
        });
      } else {
        expect(res.summary).toMatch(/^no slot on this host:/);
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('forwards batchArgs to default eln runner when batch hook is omitted and hostClaim grants a slot', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fleet-decompose-live-eln-batchargs-'));
    const argvLog = join(repo, 'eln-argv.json');
    const script = [
      'const fs = require("node:fs");',
      'fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));',
      'console.log(JSON.stringify({ envelopes: [{ state: "done", summary: "CHILD_RESULT ENT-LEDGER-UNIFY-1 pr=51236 head=abcdef123456" }] }));',
    ].join(' ');
    let released = 0;
    try {
      const ports = await liveFleetDecomposePorts({
        policy: loadFleetDecomposePolicy(),
        repo,
        eln: [process.execPath, '-e', script, argvLog],
        batchArgs: ['--repo', repo, '--max-parallel', '2'],
        hostClaim: () => ({ granted: true, why: 'ok', release: () => { released++; } }),
      });
      const res = await ports.runSubCell(SUB_CELL, 1, PARENT_GOAL, { subcells: [SUB_CELL] });
      expect(released).toBe(1);
      expect(res).toEqual({
        ok: true,
        pr: 51236,
        summary: 'CHILD_RESULT ENT-LEDGER-UNIFY-1 pr=51236 head=abcdef123456',
      });
      const argv = JSON.parse(readFileSync(argvLog, 'utf8')) as string[];
      expect(argv.slice(0, 2)).toEqual(['fleet', 'batch']);
      expect(argv).toContain('--json');
      expect(argv.slice(-4)).toEqual(['--repo', repo, '--max-parallel', '2']);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
