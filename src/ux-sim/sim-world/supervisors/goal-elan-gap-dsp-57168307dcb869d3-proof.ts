// supervisors/GOAL-ELAN-GAP-DSP-57168307DCB869D3-PROOF —
// Replays «준비 칸 224개(손 모자람 223) 대비 놀고 있는 손이 0개여서 새 일꾼을 띄워 투입할 기관이 없음».
// C1 + U1: With declared `spawn-hand`, the closed choice table offers `spawn-hand pool:224`, the brain picks it
// (stops naming `missing organ spawn-hand`), `spawn-hand` executes cleanly, and the newly opened hand pairs a cell next tick.
// E1: Without `spawn` in the pairing table, choices remain empty and a synthetic brain falls back to naming `spawn-hand`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJsonl, missingOrgansPath, writeContractFile } from '../../../kit/elan-resident/contract.js';
import { parseBrainMissing, type ElanContractFile, type ElanOrganDeps, type MissingOrganRow } from '../../../kit/elan-resident/index.js';
import { pairingFacet } from '../../../kit/elan-resident/pairing.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GOAL-ELAN-GAP-DSP-57168307DCB869D3-PROOF';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'elan-gap-dsp-'));
  try {
    const t0Ms = Date.UTC(2027, 0, 4, 1, 0, 0);
    const cells224: Cell[] = Array.from({ length: 224 }, (_, i) => ({
      id: `RDY-${String(i + 1).padStart(3, '0')}`,
      title: `Ready cell ${i + 1}`,
      status: 'yellow',
      priority: i === 0 ? 'P0' : 'P1',
      paths: [],
    }));

    // 1) E1: When the table has no `spawn-hand` row, supply starvation offers 0 choices and brain names `spawn-hand`.
    const legacyFacet = pairingFacet({
      idle: [],
      ready: cells224,
      hints: {},
      stale: [],
      target: (item, seat) => `${item}@${seat}`,
      actions: { claim: 'claim-for', release: 'unassign', hint: 'assign' },
      itemsMax: 5,
      workersPerItemMax: 3,
    });
    const e1Missing = parseBrainMissing(JSON.stringify({
      picks: [],
      missing: [{ organ: 'spawn-hand', why: '준비 칸 224개(손 모자람 223) 대비 놀고 있는 손이 0개여서 새 일꾼을 띄워 투입할 기관이 없음' }],
    }));
    if (legacyFacet.demand !== 224 || legacyFacet.choices.some(c => c.action === 'spawn-hand') || e1Missing[0]?.organ !== 'spawn-hand') {
      return { ok: false, reason: 'e1-pinned-repro-mismatch', diff: JSON.stringify({ legacyFacet, e1Missing }) };
    }
    recorder.event('e1-empty-table-repro', { demand: legacyFacet.demand, choices: legacyFacet.choices.length, missing: e1Missing[0]?.organ });

    // 2) C1 + U1: With declared `spawn-hand` in dsp agent.yaml + pairingFacet + body actions, the table offers `spawn-hand`,
    //    brain picks it instead of naming missing organ `spawn-hand`, a new idle hand opens, and `assign` moves the KPI.
    const hands: Array<Hand & { cell?: string }> = [
      { seat: 'SYNTH-W1', state: 'working', cell: 'BUSY-1' },
    ];
    const allCells: Array<Cell & { owner?: string }> = [
      ...cells224,
      { id: 'BUSY-1', title: 'Busy cell', status: 'yellow', owner: 'SYNTH-W1', paths: [] },
    ];
    const hints: Record<string, Hint> = {};
    const prompts: string[] = [];
    const missingRows: MissingOrganRow[] = [];
    const contractFiles: ElanContractFile[] = [];
    const demands: number[] = [];
    const mails: Array<{ key: string; to: string; body: string }> = [];

    const brain: VoiceLlm = {
      async complete(_system, user) {
        prompts.push(user);
        const match = /- (spawn-hand)\s+(pool:\d+)\b/u.exec(user);
        if (!match) {
          return { model: 'synth-model', text: JSON.stringify({ picks: [], missing: [{ organ: 'spawn-hand', why: '준비 칸 224개(손 모자람 223) 대비 놀고 있는 손이 0개여서 새 일꾼을 띄워 투입할 기관이 없음' }] }) };
        }
        return { model: 'synth-model', text: JSON.stringify({ picks: [{ action: match[1]!, target: match[2]!, why: '쉬는 손 0 대비 준비 칸 224개 — 새 손 투입' }], missing: [] }) };
      },
    };

    const agentDir = join(root, 'state', 'loop-agents', 'dsp');
    mkdirSync(agentDir, { recursive: true });
    const card = loadCard('dsp');
    const memory = fileAgentMemory(join(root, 'state'), card.id, card.supervisor);

    const deps: DspDeps = {
      readHands: () => hands.map(h => ({ ...h })),
      readCells: () => ({ version: '0.4.10', cells: allCells.map(c => ({ ...c })) }),
      readHints: () => ({ ...hints }),
      hint: (cell, seat) => { hints[cell] = { seat, until: new Date(t0Ms + 45 * 60_000).toISOString() }; },
      unhint: (cell) => { if (!hints[cell]) return false; delete hints[cell]; return true; },
      modelFor: () => ({ line: 'model: synth-tier', tier: 'easy' }),
      post: (key, to, body) => { mails.push({ key, to, body }); return mails.length; },
      wake: () => 'wake typed',
      recordDemand: (d) => { demands.push(d.ready); },
      spawnHand: ({ target }) => {
        hands.push({ seat: 'SYNTH-SPAWNED-1', state: 'idle', since: t0Ms });
        return { ok: true, line: `늘림 SYNTH-SPAWNED-1 (${target})`, ref: `hand-pool:${target}` };
      },
    };

    const elanOrgans = (existence: string): ElanOrganDeps => ({
      agentId: 'dsp',
      existence,
      brain: () => brain,
      contract: {
        write: (f) => { contractFiles.push(f); writeContractFile(join(root, 'state'), f); },
        missing: (row) => { missingRows.push(row); appendJsonl(missingOrgansPath(join(root, 'state')), row); },
      },
    });
    const ports: AgentPorts = {
      memory,
      post: (key, to, body) => { mails.push({ key, to, body }); return mails.length; },
      beat: () => {},
      speak: () => {},
      llm: null,
      elanOrgans,
    };

    const body = createBody({ stateRoot: join(root, 'state'), card }, deps);

    // Tick 1: breach begins (`demand = 224`, `idle = 0`)
    const r1 = await supervisorTick(card, body, ports, new Date(t0Ms));
    // Tick 2 (past self_check.after_min = 15m): brain sees `spawn-hand pool:224` in closed table, picks it, spawns SYNTH-SPAWNED-1
    const r2 = await supervisorTick(card, body, ports, new Date(t0Ms + 20 * 60_000));
    // Tick 3: newly spawned idle hand SYNTH-SPAWNED-1 pairs RDY-001 via `assign` (moves breached KPI!)
    const r3 = await supervisorTick(card, body, ports, new Date(t0Ms + 21 * 60_000));

    const sawSpawnInTable = prompts.some(p => p.includes('spawn-hand pool:224'));
    const spawnRan = r2.report.acted.some(a => a.startsWith('spawn-hand:pool:224'));
    const assignMovedKpi = r3.report.acted.some(a => a.startsWith('assign:RDY-001@SYNTH-SPAWNED-1'));
    const namedSpawnMissing = missingRows.some(m => m.organ === 'spawn-hand' && m.source === 'brain');
    const missingFilePath = missingOrgansPath(join(root, 'state'));
    const fileBrainMissing = existsSync(missingFilePath) && readFileSync(missingFilePath, 'utf8').split('\n').filter(Boolean).some(l => {
      try { const row = JSON.parse(l) as MissingOrganRow; return row.source === 'brain' && row.organ === 'spawn-hand'; } catch { return false; }
    });
    const lastContract = contractFiles[contractFiles.length - 1];

    if (!sawSpawnInTable || !spawnRan || !assignMovedKpi || namedSpawnMissing || fileBrainMissing || !lastContract || lastContract.kpi.defects !== 0 || r3.report.kpi !== 1) {
      return {
        ok: false,
        reason: 'c1-u1-spawn-hand-proof-failed',
        diff: JSON.stringify({
          sawSpawnInTable,
          acted2: r2.report.acted,
          acted3: r3.report.acted,
          kpi1: r1.report.kpi,
          kpi2: r2.report.kpi,
          kpi3: r3.report.kpi,
          namedSpawnMissing,
          lastContractKpi: lastContract?.kpi,
        }),
      };
    }

    recorder.event('c1-u1-spawn-hand-resolved', {
      sawSpawnInTable,
      spawnActed: r2.report.acted,
      assignActed: r3.report.acted,
      kpi3: r3.report.kpi,
      brainMissingCount: missingRows.filter(m => m.source === 'brain').length,
      contractDefects: lastContract.kpi.defects,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'dsp declares spawn-hand in its closed choice table, moves the starving-pool KPI, and stops naming missing organ spawn-hand',
  run,
}];
