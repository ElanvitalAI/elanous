// HEAL-FIX-FLEET-PLACEMENT-BELOW-TARGET-2612271852 — Stop «Fleet placement below target» from holding the line
// Real: nodeRefill, nodePlace, heldHosts, loadFleetConductorPolicy, lineFront, readFleetAnswer, readLineMemory.
// Made up: fake hosts, fake PR facts / seedRepair / launch ports in ctx.universeRoot.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  heldHosts,
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import {
  FLEET_LINE,
  LINE_FILE,
  lineFront,
  readFleetAnswer,
  readLineMemory,
  writeFleetLine,
} from '../../../kit/dispatch/fleet-line.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeGoal(id: string, over: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    version: '0.4.31',
    kind: 'implement',
    world: 'supervisors',
    priority: 'P1',
    title: id,
    done: `${id} done`,
    route: 'goal',
    why: '',
    status: 'verified',
    attempts: 0,
    at: '2026-12-27T22:00:00.000Z',
    triedHosts: [],
    files: [`src/${id.toLowerCase()}.ts`],
    goal: `# ${id}\n\nImplement ${id}.\n`,
    ...over,
  };
}

function readEvents(dir: string): Array<Record<string, unknown>> {
  const file = join(dir, 'events.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-FLEET-PLACEMENT-BELOW-TARGET-2612271852',
    title: 'Stop Fleet placement below target from holding the line',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'heal-placement-'));
      const conductorDir = join(root, 'loop-agents', 'fleet-conductor');
      const dspDir = join(root, 'loop-agents', 'dsp');
      const errors: string[] = [];
      const check = (id: string, name: string, expected: string, observed: string) => {
        const ok = expected === observed;
        ctx.recorder.event('heal-placement-check', { id, name, expected, observed, ok });
        if (!ok) errors.push(`${id} ${name}: expected ${expected}, observed ${observed}`);
      };

      try {
        mkdirSync(conductorDir, { recursive: true });
        mkdirSync(dspDir, { recursive: true });
        const policy = loadFleetConductorPolicy();
        let now = new Date('2026-12-27T22:52:53.500Z');
        const launched: Array<{ host: string; batchId: string; goals: string[] }> = [];
        let failHostLaunch = false;
        let allowSeed = false;

        const writeLedger = (ledger: Partial<Ledger>) => {
          writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {}, ...ledger }));
        };

        const makeDeps = (hosts: readonly string[] = ['h1']): ConductorDeps => {
          const ports = {
            hosts: () => [...hosts],
            batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 1 }),
            accountPin: () => ({ account: null, why: 'sim' }),
            capsuleReady: () => true,
            typecheckSlot: () => false,
            hqLaneText: () => '',
            prView: (pr: number) => pr === 1454
              ? { state: 'OPEN', head: 'a'.repeat(40), branch: 'fix/1454', title: 'fix(fleet): 1454', labels: [], isDraft: false, isCrossRepository: false }
              : null,
            openPrs: () => [
              { number: 1454, headRefName: 'fix/1454', headRefOid: 'a'.repeat(40), files: ['src/pr-1454.ts'], author: { login: 'elanous' } },
            ],
            repairFacts: (target: { pr: number }) => target.pr === 1454
              ? { pr: 1454, branch: 'fix/1454', head: 'a'.repeat(40), files: ['src/pr-1454.ts'], mergeable: 'MERGEABLE', state: 'OPEN' }
              : null,
            seedRepair: (_host: string, target: { pr: number }) => target.pr === 1454 && !allowSeed
              ? { ok: false, detail: 'the pull request head could not be seeded on the host' }
              : { ok: true, detail: 'seeded' },
            launch: (host: string, batchId: string, goals: readonly { id: string }[]) => {
              if (failHostLaunch && host === 'h-bad') {
                return { ok: false, detail: 'no space left on device' };
              }
              launched.push({ host, batchId, goals: goals.map(g => g.id) });
              return { ok: true, detail: 'ok' };
            },
          } as unknown as ConductorPorts;
          return { now, dir: conductorDir, runId: 'sim-heal', policy, ports, deferLaunch: false };
        };

        // C1: Replay «Fleet placement below target» (placed_per_30m: 0, WATCH woke fleet-refill).
        // A failing repair PR at the front of the line (also named in fleet-line.json) fails seedRepair on h1;
        // unrelated work behind it must still be placed in the same refill wake, while the failure signal stays visible.
        writeFleetLine(dspDir, {
          contract: FLEET_LINE,
          at: now.toISOString(),
          until: new Date(+now + 3 * 3600_000).toISOString(),
          by: 'sim',
          front: [{
            id: 'LAND-REPAIR-1454',
            rule: 'urgent',
            why: 'urgent repair',
            until: new Date(+now + 3 * 3600_000).toISOString(),
          }],
          rules: [],
        });
        writeLedger({
          goals: {
            'LAND-REPAIR-1454': makeGoal('LAND-REPAIR-1454', {
              kind: 'land-repair',
              priority: 'P0',
              pr: 1454,
              isolationLevel: 'L3',
              files: ['src/pr-1454.ts'],
            }),
            'G-UNRELATED-1': makeGoal('G-UNRELATED-1', {
              kind: 'implement',
              priority: 'P1',
              files: ['src/unrelated-1.ts'],
            }),
          },
        });

        const refill1 = await nodeRefill(makeDeps(['h1']));
        const ledger1 = readLedger(makeDeps(['h1']));
        const answer1 = readFleetAnswer(conductorDir);
        const placedIds1 = launched.flatMap(x => x.goals);
        const hasFailureSignal1 = Boolean(answer1?.refused.some(r => r.id === 'LAND-REPAIR-1454' && r.code === 'repair-refused'));
        check(
          'C1-a',
          'unrelated work continues on refill wake despite failing PR at head',
          'placed:true,repair-held:true',
          `placed:${placedIds1.includes('G-UNRELATED-1') && !placedIds1.includes('LAND-REPAIR-1454') && Number(refill1.placed ?? 0) >= 1},repair-held:${ledger1.goals['LAND-REPAIR-1454']?.status === 'verified'}`,
        );
        check(
          'C1-b',
          'failure signal remains visible in fleet-answer',
          'visible',
          hasFailureSignal1 ? 'visible' : 'missing',
        );

        // U1: Named front goal refused with repair-refused is skipped on the next tick until noFrontMin expires,
        // so it does not keep holding the front of the line.
        const memAfter1 = readLineMemory(conductorDir);
        const skipRecorded = Boolean(memAfter1.skips['LAND-REPAIR-1454'] && hasFailureSignal1);
        check(
          'U1-a',
          'refused named front goal is recorded in skips and fleet-answer',
          'recorded',
          skipRecorded ? 'recorded' : 'missing',
        );

        const nowPlus5m = new Date(+now + 5 * 60_000);
        const lineDoc = JSON.parse(readFileSync(join(dspDir, LINE_FILE), 'utf8'));
        const pickAt5m = lineFront(
          lineDoc,
          [
            { id: 'LAND-REPAIR-1454', kind: 'land-repair', priority: 'P0', version: '0.4.31', at: now.toISOString() },
            { id: 'G-UNRELATED-2', kind: 'implement', priority: 'P1', version: '0.4.31', at: now.toISOString() },
          ],
          { now: nowPlus5m, board: '0.4.31', frontRules: ['urgent'], frontMax: 5, known: () => null, skips: memAfter1.skips },
        );
        check(
          'U1-b',
          'named front goal is skipped while skip window is active',
          'named:0,skipped:1',
          `named:${pickAt5m.named.length},skipped:${pickAt5m.skipped.length}`,
        );

        const nowPlus61m = new Date(+now + 61 * 60_000);
        const pickAt61m = lineFront(
          lineDoc,
          [
            { id: 'LAND-REPAIR-1454', kind: 'land-repair', priority: 'P0', version: '0.4.31', at: now.toISOString() },
          ],
          { now: nowPlus61m, board: '0.4.31', frontRules: ['urgent'], frontMax: 5, known: () => null, skips: memAfter1.skips },
        );
        check(
          'U1-c',
          'named front goal skip expires automatically after bounded timeout',
          'named:1,skipped:0',
          `named:${pickAt61m.named.length},skipped:${pickAt61m.skipped.length}`,
        );

        // E1: Failing host is held with bounded timeout (hostCooldownMin), healthy host continues,
        // and both hostHold and seedRefused expire automatically after their bounded timeouts.
        failHostLaunch = true;
        allowSeed = true;
        now = new Date('2026-12-27T23:00:00.000Z');
        writeLedger({
          goals: {
            'G-HOST-TEST-1': makeGoal('G-HOST-TEST-1', {
              files: ['src/host-test-1.ts'],
              seedRefused: { head: 'a'.repeat(40), hosts: ['h-bad'], at: now.toISOString() },
            }),
            'G-HOST-TEST-2': makeGoal('G-HOST-TEST-2', {
              files: ['src/host-test-2.ts'],
            }),
          },
        });
        nodePlace(makeDeps(['h-bad', 'h-good']));
        const ledgerAfterHostFail = readLedger(makeDeps(['h-bad', 'h-good']));
        const badHeld = heldHosts({ now }, ledgerAfterHostFail).has('h-bad');
        const goodPlaced = Object.values(ledgerAfterHostFail.batches).some(b => b.host === 'h-good' && b.state === 'placed');
        check(
          'E1-a',
          'failing host is held while healthy host continues placing unrelated work',
          'badHeld:true,goodPlaced:true',
          `badHeld:${badHeld},goodPlaced:${goodPlaced}`,
        );

        const afterHostCooldown = new Date(+now + (policy.infraFailure.hostCooldownMin + 1) * 60_000);
        const badStillHeld = heldHosts({ now: afterHostCooldown }, ledgerAfterHostFail).has('h-bad');
        check(
          'E1-b',
          'host hold expires automatically after hostCooldownMin without manual clear',
          'expired',
          badStillHeld ? 'still-held' : 'expired',
        );

        // Also verify seedRefused expires automatically after repairMainWaitMin.
        now = new Date(+now + (policy.ship.repairMainWaitMin + 1) * 60_000);
        writeLedger({
          goals: {
            'LAND-REPAIR-1454': makeGoal('LAND-REPAIR-1454', {
              kind: 'land-repair',
              priority: 'P0',
              pr: 1454,
              isolationLevel: 'L3',
              files: ['src/pr-1454.ts'],
              seedRefused: { head: 'a'.repeat(40), hosts: ['h1'], at: new Date(+now - (policy.ship.repairMainWaitMin + 1) * 60_000).toISOString() },
            }),
          },
        });
        nodePlace(makeDeps(['h1']));
        const ledgerAfterSeedExpiry = readLedger(makeDeps(['h1']));
        check(
          'E1-c',
          'seedRefused hold expires automatically after repairMainWaitMin',
          'cleared',
          ledgerAfterSeedExpiry.goals['LAND-REPAIR-1454']?.seedRefused ? 'still-set' : 'cleared',
        );

        return errors.length ? simWorldFailure(errors.join('\n'), 'heal-fix-fleet-placement-below-target-2612271852') : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
