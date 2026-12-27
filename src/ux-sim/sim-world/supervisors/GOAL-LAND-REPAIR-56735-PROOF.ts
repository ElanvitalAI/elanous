// GOAL-LAND-REPAIR-56735-PROOF — PR #56735 merges origin/main, repairs director-catch Organ tick stale closure
// for retired organs while preserving HEAL-FIX-ORGAN-TICK-STALE-2612250522, and clears proofOnly without PR body edit.
import { mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { liveSurgery } from '../../../kit/director-catch/surgery-live.js';
import { watchHealPolicy } from '../../../kit/director-catch/heal.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as healOrganTickScenarios } from './heal-fix-organ-tick-stale-2612250522.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PR = 56735;
const OLD_HEAD = 'c8b922ab24ff5003020890da17fb60fe29e65e33';
const REPAIRED_HEAD = '56735deadbeef'.padEnd(40, 'e');
const CELL = 'HEAL-FIX-ORGAN-TICK-STALE-2612250522';
const COUNCIL_REF = 'cos/council/last-tick.json';
const COUNCIL_KEY = `Organ tick stale:${COUNCIL_REF}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56735-PROOF',
    title: 'PR #56735 merges origin/main, fixes Organ tick stale closure for retired organs, and clears proofOnly',
    async run(ctx) {
      const policy = parseLandTrainPolicy(readFileSync(join(REPO, 'graphs/policies/land-train.yaml'), 'utf8'));
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: `칸: ${CELL}`,
        names: [CELL],
        cells: [{ id: CELL, kind: 'code', owner: 'OP' }],
      };
      const oldProofOnlyFiles = [
        { path: 'src/ux-sim/sim-world/supervisors/heal-fix-organ-tick-stale-2612250522.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/supervisors/heal-fix-organ-tick-stale-2612250522.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/supervisors/heal-fix-organ-tick-stale-2612250522.yaml', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56735-PROOF.ts', removed: '0' },
      ];
      const repairedFiles = [
        ...oldProofOnlyFiles,
        { path: 'src/kit/director-catch/live.ts', removed: '2' },
      ];

      // C1: old proof-only file set is refused; adding src/kit/director-catch/live.ts clears proofOnly without PR body edit.
      const refused = proofOnly(oldProofOnlyFiles, baseFacts);
      const expectedRefusal = `proof only: ${CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
      if (!refused || refused.cell !== CELL || refused.reason !== expectedRefusal) {
        return simWorldFailure(JSON.stringify(refused), 'old proof-only file set must be refused by proofOnly');
      }
      const cleared = proofOnly(repairedFiles, baseFacts);
      if (cleared !== null) {
        return simWorldFailure(JSON.stringify(cleared), 'repaired PR #56735 with director-catch/live.ts must pass proofOnly');
      }

      // E1: existing HEAL-FIX-ORGAN-TICK-STALE-2612250522 scenario passes on origin/main,
      // and retiring an organ closes its open Organ tick stale episode cleanly.
      const healRes = await healOrganTickScenarios[0]!.run({
        ...ctx,
        universeRoot: join(ctx.universeRoot, 'heal-replay'),
      });
      if (!healRes.ok) {
        return simWorldFailure(healRes.diff ?? 'heal-fix-organ-tick-stale-2612250522 failed', 'HEAL-FIX-ORGAN-TICK-STALE-2612250522 must stay green on origin/main');
      }

      const retireRoot = join(ctx.universeRoot, 'retire-check');
      const staleMs = Date.parse('2026-12-25T03:18:23.092Z');
      let nowMs = Date.parse('2026-12-25T05:22:00.000Z');
      const touch = (rel: string, data: object, atMs: number) => {
        const at = new Date(atMs);
        writeJsonAtomic(join(retireRoot, rel), data);
        utimesSync(join(retireRoot, rel), at, at);
      };
      touch(COUNCIL_REF, { at: new Date(staleMs).toISOString() }, staleMs);
      mkdirSync(join(retireRoot, 'land-graph'), { recursive: true });
      writeJsonAtomic(join(retireRoot, 'land-graph/train.jsonl'), {});

      const db = openTriggerRegistry(retireRoot);
      try {
        registerTrigger(db, readTriggerDecl('graphs/triggers/pipeline-council.yaml', REPO), { now: new Date(staleMs), packageRoot: REPO });
        const runWatch = (atMs: number) => {
          const iso = new Date(atMs).toISOString();
          touch('land-rail/main-status.json', { head: OLD_HEAD, status: 'green', checkedAt: iso }, atMs);
          touch('loop-agents/heal/last-tick.json', { at: iso }, atMs);
          for (const rel of [
            'elan/organs/op/landing-audit.jsonl',
            'elan/organs/op/ceo-ticks.jsonl',
            'elan/organs/capacity-council/ticks.jsonl',
            'stage-meter/last-tick.json',
            'loop-agents/steward-mail/last-tick.json',
          ]) touch(rel, { at: iso }, atMs);
          return catchTick(retireRoot, atMs, {
            decisions: [],
            snapshot: { at: atMs, count: 0 },
            hosts: () => ['left', 'right'],
            git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? OLD_HEAD : '25' }),
            door: () => ({ rc: 0, out: '' }),
            surgery: liveSurgery(retireRoot, watchHealPolicy(), 'OP', () => 20),
          });
        };

        const openTick = runWatch(nowMs);
        if (!openTick.result.active.includes(COUNCIL_KEY)) {
          return simWorldFailure(JSON.stringify(openTick.result.active), 'Expected Organ tick stale before retiring pipeline-council');
        }
        db.run("UPDATE graph_trigger_registry SET stage = 'retired' WHERE graph_id = 'pipeline-council'");
        nowMs += 6 * 60_000;
        const closedTick = runWatch(nowMs);
        const healState = readJson<{ episodes: Record<string, { status: string }> }>(
          join(retireRoot, 'loop-agents/fed-auditor/catch/heal.json'),
        );
        if (closedTick.result.active.includes(COUNCIL_KEY) || healState?.episodes[COUNCIL_KEY]?.status !== 'closed') {
          return simWorldFailure(JSON.stringify({ active: closedTick.result.active, episode: healState?.episodes[COUNCIL_KEY] }), 'Expected retired organ stale-tick episode to close');
        }
      } finally {
        db.close();
      }

      // U1: landOwned refuses old proof-only head and lands repaired PR #56735 once with green same-head receipt.
      let landCalls = 0;
      const events: Record<string, unknown>[] = [];
      const oldLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(oldProofOnlyFiles, baseFacts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: OLD_HEAD } as never,
        { checks: 'fast', head: OLD_HEAD } as never,
      );
      const newLand = await landOwned(
        {
          ledger: (e) => { events.push(e); },
          systemSharePct: () => 100,
          unnamedKinds: () => [],
          landsLeft: () => 1,
          headVerdict: () => 'green',
          proofOnly: () => proofOnly(repairedFiles, baseFacts),
          land: async () => { landCalls++; return { landed: true, detail: 'merged' }; },
        },
        { pr: PR, head: REPAIRED_HEAD } as never,
        { checks: 'fast', head: REPAIRED_HEAD } as never,
      );
      if (oldLand.landed || !oldLand.detail.startsWith('proof only:') || !newLand.landed || landCalls !== 1) {
        return simWorldFailure(JSON.stringify({ oldLand, newLand, landCalls }), 'landOwned must refuse old proof-only PR and land repaired PR once');
      }

      const world = new LandWorld(ctx.seed);
      try {
        const pr = world.add({
          number: PR,
          head: REPAIRED_HEAD,
          receiptHead: OLD_HEAD,
          files: repairedFiles.map((f) => f.path),
        });
        await world.tick();
        if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'stale receipt head must be refused');
        }
        pr.receiptHead = pr.head;
        await world.tick();
        await world.tick();
        if (world.merges.get(pr.number) !== 1 || world.violations.length) {
          return simWorldFailure(JSON.stringify(world.ledger()), 'same-head green receipt must land once with zero violations');
        }
      } finally {
        world.dispose();
      }

      ctx.recorder.event('land-repair-56735', {
        pr: PR,
        oldRefused: oldLand.detail,
        repairedLanded: newLand.landed,
        landCalls,
      });
      return { ok: true, summary: 'PR #56735 merges origin/main, fixes Organ tick stale closure for retired organs, and clears proofOnly' };
    },
  },
];
