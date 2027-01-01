import { mkdirSync, rmSync } from 'node:fs';
import { readResourceLedger, recordHostReadinessHeartbeat } from '../../../resource-ledger/resource-ledger.js';
import { collectHostReadinessTick } from '../../../resource-ledger/host-readiness-collector.js';
import { heartbeatDiagnostics } from '../../../resource-ledger/host-readiness.js';
import { join } from 'node:path';
import { loadRights, type RightsPorts } from '../../../kit/agent-rights/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, flowPolicyCard, type RightsTurnDeps } from '../../../loop-agent/v3/rights-turn-kind.js';
import type { SimWorldScenario } from '../types.js';

interface SimCell {
  id: string;
  priority: string | null;
}

function makeNextBoard(seed: number): SimCell[] {
  return Array.from({ length: 40 }, (_, i) => ({
    id: `NEXT-S${seed}-${i % 2 === 0 ? 'P0' : 'P1'}-${String(i + 1).padStart(2, '0')}`,
    priority: i % 2 === 0 ? 'P0' : 'P1',
  }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BUILD-SIM-DEVICE',
    title: 'ops sim device · BRD-SUPPLY-PULL-HONEST-KPI flow KPI and next-board pull',
    async run(ctx) {
      // Retried identical readiness observations are one ledger fact, even across independent calls.
      const ledgerDir = join(ctx.universeRoot, 'readiness');
      rmSync(ledgerDir, { recursive: true, force: true });
      const ledger = join(ledgerDir, 'events.jsonl');
      const heartbeat = { host: 'sim-host', at: '2026-12-10T00:00:00.000Z', sshAvailable: true,
        maintenance: false, gateProtected: false, tools: { bun: true } };
      recordHostReadinessHeartbeat(heartbeat, ledger);
      recordHostReadinessHeartbeat(heartbeat, ledger);
      if (readResourceLedger(ledger).length !== 1) return { ok: false, diff: `identical readiness retry must write one row; got ${readResourceLedger(ledger).length}` };
      recordHostReadinessHeartbeat({ ...heartbeat, maintenance: true }, ledger);
      if (readResourceLedger(ledger).length !== 2) return { ok: false, diff: 'readiness change must write immediately' };
      // The collector and ledger are real; only the SSH machine and clock are simulated.
      const collectedLedger = join(ledgerDir, 'collected.jsonl');
      const probe = [
        '__UPTIME__\nup 2 days, load averages: 1.00 1.25 1.50', '__CORES__\n4',
        '__FREE__\nMem: 1000000 400000 100000 10000 500000 600000',
        '__DF_ROOT__\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 1000000 600000 400000 60% /',
        '__DF_TMP__\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/tmp 1000000 200000 800000 20% /tmp',
        '__TOOL_bun__\n/usr/bin/bun', '__TOOL_repoGit__\n/usr/bin/git',
      ].join('\n');
      const sampleTime = new Date('2026-12-10T00:00:00.000Z');
      const collection = await collectHostReadinessTick({
        hosts: () => [{ name: 'sim-machine', host: 'sim-machine', maintenance: true }],
        run: () => ({ status: 0, stdout: probe, stderr: '' }),
        events: () => readResourceLedger(collectedLedger),
        record: item => recordHostReadinessHeartbeat(item, collectedLedger),
        now: () => sampleTime,
      });
      const written = readResourceLedger(collectedLedger);
      const collected = written[0];
      if (collection.observed !== 1 || collection.unmeasured.length !== 0 || written.length !== 1
        || collected?.event !== 'host-readiness-heartbeat' || collected.heartbeat.host !== 'sim-machine'
        || collected.heartbeat.at !== '2026-12-10T00:00:00.000Z' || collected.heartbeat.maintenance !== true
        || collected.heartbeat.sshAvailable !== true || collected.heartbeat.tools?.bun !== true
        || collected.heartbeat.sample?.rootDiskUsedPercent !== 60 || collected.heartbeat.sample?.tmpDiskUsedPercent !== 20)
        return { ok: false, diff: `collector did not record the measured maintenance host: ${JSON.stringify({ collection, written })}` };
      const diagnosis = heartbeatDiagnostics(written, sampleTime)[0];
      if (diagnosis?.verdict !== 'UNMEASURED' || diagnosis.reason !== 'maintenance')
        return { ok: false, diff: `maintenance readiness was not withheld: ${JSON.stringify(diagnosis)}` };
      const stateRoot = join(ctx.universeRoot, 'brd-state');
      mkdirSync(stateRoot, { recursive: true });
      const card = flowPolicyCard(loadCard('brd'));
      const boards: Record<string, SimCell[]> = {
        '0.4.10': [],
        '0.4.11': [...makeNextBoard(ctx.seed), { id: `NEXT-S${ctx.seed}-P2-STAY`, priority: 'P2' }],
      };
      let readyCount = 0;
      let claimsRate = 12;
      const calls: string[] = [];
      const cards: Array<{ key: string; to: string; body: string }> = [];

      const ports: RightsPorts = {
        record: (kind, subject, why) => {
          calls.push(`record:${kind}:${subject}:${why}`);
          return 'case:rights:ops-sim';
        },
        receipt: (m, s) => {
          calls.push(`receipt:${m}:${s}`);
          return true;
        },
        mail: (to, body, kind) => {
          calls.push(`mail:${to}:${kind}:${body}`);
          return 601 + calls.length;
        },
        eln: argv => {
          calls.push(`eln:${argv.join(' ')}`);
          if (argv[0] === 'release' && argv[2] === 'move') {
            const id = argv[3]!;
            const from = argv[argv.indexOf('--from') + 1]!;
            const to = argv[argv.indexOf('--to') + 1]!;
            const found = (boards[from] ?? []).find(c => c.id === id);
            if (!found) return { ok: false, out: `${id} absent on ${from}` };
            boards[from] = boards[from]!.filter(c => c.id !== id);
            (boards[to] ??= []).push(found);
            readyCount += 1;
          }
          return { ok: true, out: '' };
        },
      };

      const deps: RightsTurnDeps = {
        spec: () => ({
          rights: 'graphs/policies/brd.yaml#rights',
          measure: 'readyToClaimPerH',
          context: [['release', 'checklist', 'green-triage', '--json']],
          tab: 'BRD',
          pull: { stock: 'readyCells', action: 'cell-move', then: 'ask-dsp', priorities: ['P0', 'P1'], max: 30 },
        }),
        table: ref => loadRights(ref),
        measure: key => (key === 'readyToClaimPerH' ? claimsRate : key === 'readyCells' ? readyCount : null),
        boards: () => ({ current: '0.4.10', next: '0.4.11' }),
        readyOn: v => [...(boards[v] ?? [])],
        situation: () => `sim ready=${readyCount} claims=${claimsRate}`,
        tabLive: () => false,
        context: () => null,
        llm: () => null,
        ports,
        post: (key, to, body) => {
          if (cards.some(c => c.key === key)) return null;
          cards.push({ key, to, body });
          return 700 + cards.length;
        },
      };

      const body = createRightsTurnBody({ stateRoot, card }, deps);
      const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
      const posts: Array<{ key: string; to: string; body: string }> = [];
      const agentPorts: AgentPorts = {
        memory,
        post(key, to, b) {
          posts.push({ key, to, body: b });
          return 800 + posts.length;
        },
        beat: () => {},
        llm: null,
      };

      const r1 = await tickAgent(card, body, agentPorts, new Date('2026-12-10T00:30:00Z'));
      const turn1Count = boards['0.4.10']!.length;
      if (r1.kpiOk !== false || turn1Count !== 30) {
        return { ok: false, diff: `turn1 expected kpiOk=false and 30 moved, got kpiOk=${r1.kpiOk} len=${turn1Count}` };
      }

      const r2 = await tickAgent(card, body, agentPorts, new Date('2026-12-10T01:05:00Z'));
      const turn2Count = boards['0.4.10']!.length;
      if (r2.kpiOk !== false || turn2Count !== 40) {
        return { ok: false, diff: `turn2 expected 40 total on current board, got ${turn2Count}` };
      }
      if (boards['0.4.11']!.map(c => c.id).join(',') !== `NEXT-S${ctx.seed}-P2-STAY`) {
        return { ok: false, diff: `P2 cell was not left alone on next board: ${JSON.stringify(boards['0.4.11'])}` };
      }

      claimsRate = 52;
      const callsBefore = calls.length;
      const r3 = await tickAgent(card, body, agentPorts, new Date('2026-12-10T01:40:00Z'));
      if (r3.kpiOk !== true || calls.length !== callsBefore) {
        return { ok: false, diff: `turn3 expected kpiOk=true and 0 extra calls, got kpiOk=${r3.kpiOk} extra=${calls.length - callsBefore}` };
      }
      if (!calls.some(c => c.startsWith('record:rights:supply-pull-stock 0.4.10:당김 전후 재고 합 41→41'))) {
        return { ok: false, diff: `missing stock-conservation ledger entry in calls: ${JSON.stringify(calls.filter(c => c.startsWith('record:')))}` };
      }

      // Empty next-board failure path: 0 current ready + 0 next ready + claims 0 -> 0 moves, kpiOk false, ask-dsp still emitted
      const emptyRoot = join(ctx.universeRoot, 'brd-empty-next');
      mkdirSync(emptyRoot, { recursive: true });
      const emptyCalls: string[] = [];
      const emptyBody = createRightsTurnBody(
        { stateRoot: emptyRoot, card },
        {
          ...deps,
          measure: key => (key === 'readyToClaimPerH' ? 0 : key === 'readyCells' ? 0 : null),
          boards: () => ({ current: '0.4.10', next: '0.4.11' }),
          readyOn: () => [],
          ports: {
            ...ports,
            record: (kind, subject, why) => { emptyCalls.push(`record:${kind}:${subject}:${why}`); return 'case:empty'; },
            mail: (to, msgBody, kind) => { emptyCalls.push(`mail:${to}:${kind}:${msgBody}`); return 901; },
            eln: () => ({ ok: true, out: '' }),
          },
        },
      );
      const rEmpty = await tickAgent(card, emptyBody, { ...agentPorts, memory: fileAgentMemory(emptyRoot, card.id, card.supervisor) }, new Date('2026-12-10T02:00:00Z'));
      if (rEmpty.kpiOk !== false || !emptyCalls.some(c => c.startsWith('mail:DSP:request:[BRD · 배정 요청] 0.4.10 준비됨'))) {
        return { ok: false, diff: `empty next board must emit ask-dsp with kpiOk=false; kpiOk=${rEmpty.kpiOk} calls=${JSON.stringify(emptyCalls)}` };
      }

      ctx.recorder.event('brd.supply-pull.honest-kpi', {
        movedTurn1: 30,
        movedTotal: boards['0.4.10']!.length,
        p2Kept: boards['0.4.11']![0]?.id ?? null,
        kpiTurn1: r1.kpiOk,
        kpiTurn3: r3.kpiOk,
        emptyNextAskDsp: true,
      });
      return { ok: true };
    },
  },
];
