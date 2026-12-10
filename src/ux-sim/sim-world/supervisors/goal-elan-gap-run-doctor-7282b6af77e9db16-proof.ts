// supervisors/GOAL-ELAN-GAP-RUN-DOCTOR-7282B6AF77E9DB16-PROOF —
// Replays «미정상화 사건 226건이 SLA 60분을 넘겼는데, 주인(L0)에게 이유와 함께 알릴 행동이 표에 없다».
// E1: Without `card-loop-owner` in the closed choice table, the brain sees an empty table and names `card-loop-owner`.
// C1 + U1: With `card-loop-owner` declared in `run-doctor/agent.yaml` and exposed in `elanFacet.organChoices`, the table
// offers `card-loop-owner loop:...`, the brain picks it cleanly, stops naming it missing, and escalates open SLA cases.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCase, readCases } from '../../../kit/case-ledger/index.js';
import { appendJsonl, missingOrgansPath, writeContractFile } from '../../../kit/elan-resident/contract.js';
import { parseBrainMissing, type ElanContractFile, type ElanOrganDeps, type MissingOrganRow } from '../../../kit/elan-resident/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { createBody, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { LOOP_CASE_DOMAIN } from '../../../loop-agent/bodies/loop-exceptions.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GOAL-ELAN-GAP-RUN-DOCTOR-7282B6AF77E9DB16-PROOF';

async function run({ recorder }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'elan-gap-rd-'));
  try {
    const t0Ms = Date.UTC(2027, 0, 4, 1, 0, 0);

    // 1) E1: Recurrence when table has no card-loop-owner row -> brain names missing organ card-loop-owner.
    const e1Missing = parseBrainMissing(JSON.stringify({
      picks: [],
      missing: [{ organ: 'card-loop-owner', why: '미정상화 사건 226건이 SLA 60분을 넘겼는데, 주인(L0)에게 이유와 함께 알릴 행동이 표에 없다' }],
    }));
    if (e1Missing[0]?.organ !== 'card-loop-owner') {
      return { ok: false, reason: 'e1-pinned-repro-mismatch', diff: JSON.stringify(e1Missing) };
    }
    recorder.event('e1-empty-table-repro', { missing: e1Missing[0]?.organ });

    // 2) C1 + U1: 226 open loop cases past SLA 60m + quiet handStall (0 stalls) + breached re_success_ratio.
    const stateRoot = join(root, 'state');
    const caseRoot = join(root, 'cases');
    const detectedAt = new Date(t0Ms - 90 * 60_000);
    const totalCases = 226;
    for (let i = 0; i < totalCases; i++) {
      const id = `loop:synth-loop-${String(i + 1).padStart(3, '0')}@2027-01-04T00:00`;
      openCase(caseRoot, {
        domain: LOOP_CASE_DOMAIN,
        id,
        subject: `synth-loop-${i + 1} 예외`,
        owner: 'TC',
        slaMin: 60,
        by: 'RUN-DOCTOR',
        why: 'last fire exception · synthetic sla overrun',
      }, detectedAt);
    }

    const redSettled: RedGate = {
      id: 'rd-1',
      pr: 99001,
      head: 'abcdef1234567890abcdef1234567890abcdef12',
      host: 'synth-host-a',
      at: t0Ms - 90 * 60_000,
      stage: 'focused',
      exit: 1,
      failure: 'FOCUSED_NEW_FAILURE',
      mode: 'light',
      focused: [],
    };

    let postFails = true;
    const postedCards: Array<{ key: string; to: string; body: string }> = [];
    const prompts: string[] = [];
    const missingRows: MissingOrganRow[] = [];
    const contractFiles: ElanContractFile[] = [];

    const brain: VoiceLlm = {
      async complete(_system, user) {
        prompts.push(user);
        const match = /- (card-loop-owner)\s+(loop:\S+)\b/u.exec(user);
        if (!match) {
          return { model: 'synth-model', text: JSON.stringify({ picks: [], missing: [{ organ: 'card-loop-owner', why: '미정상화 사건 226건이 SLA 60분을 넘겼는데, 주인(L0)에게 이유와 함께 알릴 행동이 표에 없다' }] }) };
        }
        return { model: 'synth-model', text: JSON.stringify({ picks: [{ action: match[1]!, target: match[2]!, why: 'SLA 60분 초과 미정상화 사건 주인에게 이유와 함께 알린다' }], missing: [] }) };
      },
    };

    const scan = {
      total: totalCases,
      faults: [],
      status: Object.fromEntries(Array.from({ length: totalCases }, (_, i) => [`synth-loop-${String(i + 1).padStart(3, '0')}`, 'exception'])),
      retired: [],
    };

    const deps: RunDoctorDeps = {
      redGates: () => [redSettled],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => ['synth-host-a', 'synth-host-b'],
      inflight: () => false,
      diagnoses: () => [{ id: 'red:rd-1', at: new Date(t0Ms - 60_000).toISOString(), subject: 'pre-diag', cls: 'focused-new-failure', kind: 'content', rx: 'author fix' }],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'none' }),
      recordRetry: () => {},
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => [],
        recheck: async () => ({ ok: true, why: 'ok' }),
        approve: async () => ({ ok: true, line: 'ok' }),
        post: () => 1,
        record: () => {},
        recordKpi: () => ({ ok: true, line: 'ok' }),
      },
      loops: {
        caseRoot,
        faults: () => scan,
        railAt: () => null,
        retry: () => ({ ok: true, line: 'retried' }),
        post: (key, to, body) => {
          if (postFails) return false;
          postedCards.push({ key, to, body });
          return postedCards.length;
        },
      },
    };

    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
    const elanOrgans = (existence: string): ElanOrganDeps => ({
      agentId: 'run-doctor',
      existence,
      brain: () => brain,
      contract: {
        write: (f) => { contractFiles.push(f); writeContractFile(stateRoot, f); },
        missing: (row) => { missingRows.push(row); appendJsonl(missingOrgansPath(stateRoot), row); },
      },
    });
    const ports: AgentPorts = {
      memory,
      post: () => 1,
      beat: () => {},
      speak: () => {},
      llm: null,
      elanOrgans,
    };

    const body = createBody({ stateRoot, card }, deps);

    // Tick 1: mail delivery temporarily fails so acted-0 opens the self-check contradiction clock (`card-loop-owner` in table)
    await supervisorTick(card, body, ports, new Date(t0Ms));
    // Tick 2 (past self_check.after_min = 15m and cooldown_min = 30m): mail restored; brain runs, sees `card-loop-owner` in table, picks it, escalates SLA cases
    postFails = false;
    const r2 = await supervisorTick(card, body, ports, new Date(t0Ms + 31 * 60_000));

    const sawCardInTable = prompts.some(p => p.includes('- card-loop-owner loop:synth-loop-'));
    const actedCard = r2.report.acted.filter(a => a.startsWith('card-loop-owner:loop:synth-loop-'));
    const openBefore = totalCases;
    const escalatedNow = readCases(caseRoot, LOOP_CASE_DOMAIN).filter(c => c.state === 'escalated').length;
    const namedCardMissing = missingRows.some(m => m.organ === 'card-loop-owner' && m.source === 'brain');
    const missingFilePath = missingOrgansPath(stateRoot);
    const fileBrainMissing = existsSync(missingFilePath) && readFileSync(missingFilePath, 'utf8').split('\n').filter(Boolean).some(l => {
      try { const row = JSON.parse(l) as MissingOrganRow; return row.source === 'brain' && row.organ === 'card-loop-owner'; } catch { return false; }
    });

    if (!sawCardInTable || !actedCard.length || escalatedNow === 0 || postedCards.length === 0 || namedCardMissing || fileBrainMissing) {
      return {
        ok: false,
        reason: 'c1-u1-card-loop-owner-proof-failed',
        diff: JSON.stringify({ sawCardInTable, actedCardCount: actedCard.length, escalatedNow, postedCount: postedCards.length, namedCardMissing, promptsCount: prompts.length }),
      };
    }

    recorder.event('c1-u1-card-loop-owner-resolved', {
      sawCardInTable,
      actedCount: actedCard.length,
      escalatedCount: escalatedNow,
      remainingOpenCount: totalCases - escalatedNow,
      brainMissingCount: missingRows.filter(m => m.source === 'brain').length,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'run-doctor exposes card-loop-owner in its closed table for SLA-exceeded loop cases and stops naming it missing',
  run,
}];
