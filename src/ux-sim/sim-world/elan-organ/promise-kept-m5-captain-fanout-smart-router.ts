// PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER — The code does what M5-CAPTAIN-FANOUT-SMART-ROUTER promised.
// Verifies through the shipped entries (driveLiveOrgan, captainFleetDoor/captainFleetOpen, captainChooser, memberAutopsy, organTick, aggregate-receipt.yaml):
// C1: Captain places 5 members through fleet leases & smart router — 5 placement rows with router reasons naming skipped route, chosen route, and host.
// E1: All existing M5-CAPTAIN-FANOUT-SMART-ROUTER checks still hold — host loss -> captain re-election + lease release, spot preemption -> replacement body on survivor host, partial failure -> autopsy@1, 2x same failure -> unit.blocked + lesson/escalation.
// U1: Synthetic "Union goal 1" -> 5 members across 2 hosts, 1 aggregate receipt, live level (no shadow mode).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { brainFor, loadBrainDoorPolicy } from '../../../kit/brain-door/index.js';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type CaptainPlacement } from '../../../kit/elan-organ/live.js';
import { captainChooser, captainFleetDoor, memberAutopsy } from '../../../kit/elan-organ/live-wiring.js';
import { parseOrganSpec, withVerbCalls } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import { fileLeaseStore, foldLeases, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { goalCell, loadAssignPolicy } from '../../../worker/assign.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-M5-CAPTAIN-FANOUT-SMART-ROUTER',
  title: 'The code does what M5-CAPTAIN-FANOUT-SMART-ROUTER promised',
  async run(ctx) {
    try {
      const world = parse(readFileSync(join(import.meta.dir, 'elan-organ-cross-host.facts.yaml'), 'utf8'));
      const hosts: string[] = world.hosts;
      const failed = ctx.seed % hosts.length;
      const base = parseOrganSpec(readFileSync(join(import.meta.dir,
        '../../../../graphs/loop-agents/_organs/land-repair/organ.yaml'), 'utf8')).spec!;
      assert.equal(base.level, 'live', `U1: expected live organ level (no shadow mode), observed ${base.level}`);
      const units = Array.from({ length: 5 }, (_, i) => ({ id: `part-${i}`, goal: `Union goal / part ${i}` }));
      const spec = withVerbCalls({ ...base, members: base.members.map(m => m.kind === 'task' ? { ...m, max: units.length } : m) },
        shippedVerbCatalog().catalog);
      assert.equal(spec.level, 'live', `U1: expected live spec level (no shadow mode), observed ${spec.level}`);
      const policy = loadAssignPolicy()!;
      const voice = loopVoicePolicy();
      const routes = liveRouteLookup();
      const families = loadBrainFamilies();
      const doorPolicy = loadBrainDoorPolicy();
      const owner = spec.id;

      for (const fault of ['recovered', false, true] as const) {
        let clock = Date.parse(world.startedAt);
        let state: OrganState | null = null;
        let board = emptyBoard();
        let starts = 0;
        let preemptedOnce = false;
        const store = fileLeaseStore(join(ctx.universeRoot, `leases-${fault}.jsonl`));
        const parts = { policy, store, now: () => clock, silenceMin: writerLeaseSilenceMin() };
        const survivor = hosts[1 - failed]!;
        const host = () => starts >= units.length ? survivor : hosts[(starts + failed) % hosts.length]!;
        const leaseKey = (slot: string): string => `organ:${spec.id}:seed-${ctx.seed}-${fault}:${slot}`;

        const result = await driveLiveOrgan({ spec, units, maxTicks: 8, tickEveryMs: 1 }, {
          now: () => new Date(clock),
          sleep: async () => {},
          emit: () => {},
          door: captainFleetDoor(parts, owner, leaseKey, survivor, spec.id),
          brainOf(need) {
            const choose = captainChooser({
              policy: () => doorPolicy,
              ask: ({ role, candidates = [] }) => brainFor({ role, candidates, host: host(), nowMs: clock }, {
                book: new Map(), caps: {}, usage: [], pace: {}, defaultCapPct: 100,
                routeDown: id => id === candidates[0]?.id ? 'unavailable' : null,
              }, doorPolicy.policy!),
            }, host());
            return elanBrain({ agent: need.template! }, voice, routes, families, new Set(), choose);
          },
          async start(req) {
            const placed = host();
            const elan = `member-${++starts}`;
            const preempted = !!fault && (fault !== 'recovered' || !preemptedOnce) && req.units[0]?.id === 'part-0';
            if (preempted) preemptedOnce = true;
            const unit = req.units[0]!.id;
            return {
              elan,
              host: placed,
              done: preempted
                ? Promise.reject(new Error('pod-vanished'))
                : Promise.resolve({
                  verdict: 'done' as const,
                  reason: 'verified',
                  artifacts: [{
                    apiVersion: 'elanous/elan-artifact@1' as const,
                    id: `member.${unit}`,
                    kind: 'doc' as const,
                    title: unit,
                    path: `member/${unit}/receipt.json`,
                    version: 1,
                    facts: {},
                    producedBy: { elan, template: req.template, role: req.role },
                  }],
                }),
            };
          },
          autopsy: reason => memberAutopsy(ctx.universeRoot, reason),
          async tick(facts, now, deps) {
            const lost = fault && starts > 0;
            const next = await organTick(spec, state, {
              ...facts,
              placement: { convener: hosts[failed]!, doctor: survivor },
              hosts: { [hosts[failed]!]: lost ? 'down' : 'up', [survivor]: 'up' },
            }, board, now, deps);
            state = next.state;
            board = next.board;
            clock += 60_000;
            return next;
          },
        });

        const leases = [...foldLeases(store.read()).values()];
        const unended = leases.filter(l => !l.endedAt).map(l => l.cell);
        assert.deepEqual(unended, [], `E1: expected no unreleased leases (${fault}), observed ${JSON.stringify(unended)}`);

        if (fault === 'recovered') {
          const elections = result.moves.filter(m => m.kind === 'elect').map(m => m.by);
          assert.deepEqual(elections, ['convener:convener', 'repairer:slot-2', 'doctor:doctor'],
            `E1: expected captain re-election after host loss, observed ${JSON.stringify(elections)}`);
          const workers = [leases[0]?.assignment?.worker, leases.at(-1)?.assignment?.worker];
          assert.ok(workers[0] && workers[1] && workers[0] !== workers[1] && leases.at(-1)?.assignment?.host === survivor,
            `E1: expected a different replacement body on ${survivor}, observed ${JSON.stringify({ workers, host: leases.at(-1)?.assignment?.host })}`);
          const autopsies = result.events.filter(e => e.kind === 'autopsy@1' && e.route === 'recover');
          assert.equal(autopsies.length, 1,
            `E1: expected 1 autopsy@1 recover event on single preemption, observed ${autopsies.length}`);
        }

        if (!fault) {
          assert.equal(result.dissolved, true, `U1: expected live organ to dissolve after all 5 units finish, observed dissolved=${result.dissolved}`);
          assert.ok(typeof result.note?.lesson === 'string' && result.note.lesson.length > 0,
            `U1: expected dissolution memory lesson, observed ${JSON.stringify(result.note?.lesson)}`);

          const receipts = result.events.filter(e => e.type === 'memory.saved');
          assert.equal(receipts.length, 1, `C1: expected 1 memory.saved captain receipt, observed ${receipts.length}`);
          const rows = (receipts[0]!.placements ?? []) as CaptainPlacement[];
          assert.equal(rows.length, 5, `C1: expected 5 captain placement rows, observed ${rows.length}`);
          const placedUnits = rows.flatMap(p => p.units).sort();
          const placedHosts = [...new Set(rows.map(p => p.host))].sort();
          assert.deepEqual(placedUnits, units.map(u => u.id).sort(),
            `U1: expected five deployed members, observed ${JSON.stringify(placedUnits)}`);
          assert.deepEqual(placedHosts, [...hosts].sort(),
            `U1: expected placements on ${JSON.stringify([...hosts].sort())}, observed ${JSON.stringify(placedHosts)}`);
          assert.equal(leases.length, 5, `C1: expected 5 fleet leases, observed ${leases.length}`);

          for (const row of rows) {
            const lease = leases.find(l => l.cell === goalCell(leaseKey(row.slot)).id);
            assert.ok(lease, `C1: expected fleet lease for ${row.slot}, observed none`);
            assert.equal(lease.assignment?.worker, row.body,
              `C1: expected lease worker ${row.body} for ${row.slot}, observed ${lease.assignment?.worker}`);
            assert.equal(lease.assignment?.host, row.host,
              `C1: expected lease host ${row.host} for ${row.slot}, observed ${lease.assignment?.host}`);
            const elanRecord = result.elans.find(e => e.lease === row.slot);
            assert.ok(elanRecord, `C1: expected elan record for ${row.slot}, observed none`);
            assert.equal(lease.assignment?.brain, elanRecord.brain.model,
              `C1: expected lease brain ${elanRecord.brain.model} for ${row.slot}, observed ${lease.assignment?.brain}`);
            assert.ok(
              row.reason.includes('skipped') && row.reason.includes(row.route) && !!row.host && row.reason.includes(row.host),
              `C1: expected smart router reason naming skipped route, chosen route ${row.route}, and host ${row.host}, observed ${JSON.stringify(row.reason)}`,
            );
          }

          const outputs = Object.values(result.outputs).flat();
          const inputParts = outputs.map(a => ({
            part: a.id.slice('member.'.length),
            units: [a.id.slice('member.'.length)],
            outcome: 'done',
            files: [],
            base: null,
            evidence: [a.path],
          }));
          const outputUnits = inputParts.map(p => p.part).sort();
          assert.deepEqual(outputUnits, placedUnits,
            `U1: expected outputs for deployed members ${JSON.stringify(placedUnits)}, observed ${JSON.stringify(outputUnits)}`);
          const root = join(ctx.universeRoot, 'placed-aggregate');
          const ledger = join(root, 'receipt.jsonl');
          const aggregate = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
            quiet: true,
            input: {
              ask: 'Union goal 1',
              context: {
                cell: 'M5-RECEIPT-ONE-AGGREGATE',
                parts: inputParts,
                units: units.map(u => u.id),
                receipt_ledger: ledger,
              },
            },
            deps: { root },
          });
          assert.deepEqual(aggregate.path, ['aggregate', 'receipt', 'done'],
            `U1: expected aggregate receipt path, observed ${JSON.stringify(aggregate.path)}`);
          const aggregateRows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
          assert.equal(aggregateRows.length, 1, `U1: expected one aggregate receipt, observed ${aggregateRows.length}`);
          assert.equal(aggregateRows[0]?.status, 'PASS', `U1: expected PASS aggregate receipt, observed ${aggregateRows[0]?.status}`);
          const links = aggregateRows[0]?.details?.aggregate?.members?.map((m: { part: string; evidence: string[] }) => [m.part, m.evidence]).sort();
          const expectedLinks = inputParts.map(p => [p.part, p.evidence]).sort();
          assert.deepEqual(links, expectedLinks, `U1: expected deployed member links ${JSON.stringify(expectedLinks)}, observed ${JSON.stringify(links)}`);

          ctx.recorder.event('captain.receipt', { rows });
        }

        if (fault) {
          const elections = result.moves.filter(m => m.kind === 'elect').map(m => m.by);
          assert.deepEqual(elections, ['convener:convener', 'repairer:slot-2', 'doctor:doctor'],
            `E1: expected captain re-election (${fault}), observed ${JSON.stringify(elections)}`);
          assert.equal(starts, 6, `E1: expected 6 member starts after preemption (${fault}), observed ${starts}`);
          assert.equal(leases.at(-1)?.assignment?.host, survivor,
            `E1: expected replacement lease on survivor ${survivor} (${fault}), observed ${leases.at(-1)?.assignment?.host}`);
          assert.notEqual(leases[0]?.assignment?.worker, leases.at(-1)?.assignment?.worker,
            `E1: expected replacement worker to differ from ${leases[0]?.assignment?.worker} (${fault}), observed ${leases.at(-1)?.assignment?.worker}`);

          if (fault === true) {
            const autopsies = result.events.filter(e => e.kind === 'autopsy@1' && e.route === 'recover');
            assert.equal(autopsies.length, 2,
              `E1: expected 2 autopsy@1 recover events on repeated failure, observed ${autopsies.length}`);
            const blockedMove = result.moves.find(m => m.kind === 'unit.blocked' && m.units?.includes('part-0'));
            assert.ok(blockedMove,
              `E1: expected unit.blocked move for part-0 after 2x same failure, observed moves=${JSON.stringify(result.moves.map(m => m.kind))}`);
            const humanNeeded = result.events.find(e => e.type === 'human.needed' && e.unit === 'part-0');
            assert.ok(humanNeeded,
              `E1: expected human.needed event for blocked part-0, observed events=${JSON.stringify(result.events.filter(e => e.type === 'human.needed'))}`);
            continue;
          }

          const artifacts = Object.values(result.outputs).flat();
          const recoveredParts = artifacts.map(a => ({
            part: a.id.slice('member.'.length),
            units: [a.id.slice('member.'.length)],
            outcome: 'done',
            files: [],
            base: null,
            evidence: [a.path],
          }));
          const root = join(ctx.universeRoot, 'recovered-aggregate');
          const ledger = join(root, 'receipt.jsonl');
          const aggregate = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/aggregate-receipt.yaml'), {
            quiet: true,
            input: {
              ask: 'Union goal',
              context: {
                cell: 'M5-RECEIPT-ONE-AGGREGATE',
                parts: recoveredParts,
                units: units.map(u => u.id),
                receipt_ledger: ledger,
              },
            },
            deps: { root },
          });
          assert.deepEqual(aggregate.path, ['aggregate', 'receipt', 'done'],
            `E1: expected recovered aggregate receipt path, observed ${JSON.stringify(aggregate.path)}`);
          const aggregateRows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
          assert.equal(aggregateRows.length, 1, `E1: expected one recovered aggregate receipt, observed ${aggregateRows.length}`);
          assert.equal(aggregateRows[0]?.status, 'PASS', `E1: expected PASS recovered aggregate receipt, observed ${aggregateRows[0]?.status}`);
          const recoveredLinks = aggregateRows[0]?.details?.aggregate?.members?.map((m: { part: string; evidence: string[] }) => [m.part, m.evidence]).sort();
          const wantedLinks = units.map(u => [u.id, [`member/${u.id}/receipt.json`]]).sort();
          assert.deepEqual(recoveredLinks, wantedLinks,
            `E1: expected five recovered member links ${JSON.stringify(wantedLinks)}, observed ${JSON.stringify(recoveredLinks)}`);
        }
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0 });
      return { ok: true };
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    }
  },
}];
