// supervisors/GOAL-ELAN-GAP-RUN-DOCTOR-AE40073360CAFC28-PROOF —
// Replays «기반(infra) 실패를 다른 호스트로 한 번 자동 재실행하는 행동이 표에 없다. 그래서 재성공 비율 0.5 목표에 직접 손댈 수 없다.»
// E1: Recurrence when the table lacks `retry-other-host` -> brain names missing organ `rerun-infra-other-host`.
// C1 + U1: With `retry-other-host` exposed in `elanFacet.organChoices`, run-doctor's brain picks it, reruns the infra failure on another host, moves `re_success_ratio`, and stops naming `rerun-infra-other-host`.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJsonl, missingOrgansPath, writeContractFile } from '../../../kit/elan-resident/contract.js';
import { parseBrainMissing, type ElanContractFile, type ElanOrganDeps, type MissingOrganRow } from '../../../kit/elan-resident/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { createBody, type RedGate, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts, VoiceLlm } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const ID = 'GOAL-ELAN-GAP-RUN-DOCTOR-AE40073360CAFC28-PROOF';

async function run({ recorder, seed }: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'elan-gap-rd-infra-'));
  try {
    const seedNum = seed || 1;
    const t0Ms = Date.UTC(2027, 0, 4, 2, seedNum, 0);

    // 1) E1: Recurrence when closed table lacks retry-other-host -> brain names rerun-infra-other-host.
    const e1Missing = parseBrainMissing(JSON.stringify({
      picks: [],
      missing: [{ organ: 'rerun-infra-other-host', why: '기반(infra) 실패를 다른 호스트로 한 번 자동 재실행하는 행동이 표에 없다. 그래서 재성공 비율 0.5 목표에 직접 손댈 수 없다.' }],
    }));
    if (e1Missing[0]?.organ !== 'rerun-infra-other-host') {
      return { ok: false, reason: 'e1-pinned-repro-mismatch', diff: JSON.stringify(e1Missing) };
    }
    recorder.event('e1-empty-table-repro', { missing: e1Missing[0]?.organ, seed: seedNum });

    // 2) C1 + U1: Infra RED gate failure on synth-host-a with healthy synth-host-b -> retry-other-host offered in organChoices.
    const stateRoot = join(root, 'state');
    const redId = `rd-infra-s${seedNum}`;
    const redGate: RedGate = {
      id: redId,
      pr: 99100 + seedNum,
      head: `abcdef${String(seedNum).padStart(2, '0')}1234567890abcdef1234567890abcdef`,
      host: 'synth-host-a',
      at: t0Ms - 90 * 60_000,
      stage: 'checkout',
      exit: 124,
      failure: 'INFRA_DISK_TIMEOUT',
      mode: 'light',
      focused: [],
    };

    let retriedOnce = false;
    let hostsDown = true;
    const prompts: string[] = [];
    const missingRows: MissingOrganRow[] = [];
    const contractFiles: ElanContractFile[] = [];

    const brain: VoiceLlm = {
      async complete(_system, user) {
        prompts.push(user);
        const match = /- (retry-other-host)\s+(red:\S+)\b/u.exec(user);
        if (!match) {
          return { model: 'synth-model', text: JSON.stringify({ picks: [], missing: [{ organ: 'rerun-infra-other-host', why: '기반(infra) 실패를 다른 호스트로 한 번 자동 재실행하는 행동이 표에 없다. 그래서 재성공 비율 0.5 목표에 직접 손댈 수 없다.' }] }) };
        }
        return { model: 'synth-model', text: JSON.stringify({ picks: [{ action: match[1]!, target: match[2]!, why: '기반(infra) 실패를 다른 호스트로 한 번 자동 재실행해 재성공 비율 목표를 회복한다' }], missing: [] }) };
      },
    };

    const deps: RunDoctorDeps = {
      hosts: () => (hostsDown ? ['synth-host-a'] : ['synth-host-a', 'synth-host-b']),
      planningHosts: () => (hostsDown ? ['synth-host-a'] : ['synth-host-a', 'synth-host-b']),
      redGates: () => [redGate],
      greens: () => (retriedOnce ? new Map([[redGate.pr!, t0Ms + 31 * 60_000]]) : new Map()),
      failedRuns: () => [],
      inflight: () => false,
      diagnoses: () => [{ id: `red:${redId}`, at: new Date(t0Ms - 60_000).toISOString(), subject: 'pre-diag-infra', cls: 'infra-disk-timeout', kind: 'infra', rx: 'retry other host' }],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => (retriedOnce ? [{ key: `${redGate.id}:${redGate.pr}:${redGate.head}`, host: 'synth-host-b', outcome: 'green', at: new Date(t0Ms + 31 * 60_000).toISOString() }] : []),
      retry: () => {
        retriedOnce = true;
        return { ok: true, line: 'retried on synth-host-b' };
      },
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
        caseRoot: join(root, 'cases'),
        faults: () => ({ total: 0, faults: [], status: {}, retired: [], failed: [], at: new Date(t0Ms).toISOString() }),
        railAt: () => null,
        retry: () => ({ ok: false, line: 'none' }),
        post: () => 1,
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

    // Tick 1: Only synth-host-a up so retry-other-host has no target host yet, opening the self-check clock on breached re_success_ratio (0 < 0.5).
    const r1 = await supervisorTick(card, body, ports, new Date(t0Ms));
    // Tick 2 (past self_check.after_min and cooldown_min): synth-host-b is up; retry-other-host appears in organChoices, brain picks it.
    hostsDown = false;
    const r2 = await supervisorTick(card, body, ports, new Date(t0Ms + 31 * 60_000));
    // Tick 3: observe post-retry re_success_ratio recovery (0 -> 1).
    const r3 = await supervisorTick(card, body, ports, new Date(t0Ms + 62 * 60_000));

    const sawRetryInTable = prompts.some(p => p.includes(`- retry-other-host red:${redId}`));
    const actedRetry = r2.report.acted.filter(a => a === `retry-other-host:red:${redId}`);
    const kpiAfter = r3.report.kpi;
    const namedMissing = missingRows.some(m => m.organ === 'rerun-infra-other-host' && m.source === 'brain');
    const missingFilePath = missingOrgansPath(stateRoot);
    const fileBrainMissing = existsSync(missingFilePath) && readFileSync(missingFilePath, 'utf8').split('\n').filter(Boolean).some(l => {
      try { const row = JSON.parse(l) as MissingOrganRow; return row.source === 'brain' && row.organ === 'rerun-infra-other-host'; } catch { return false; }
    });

    if (!sawRetryInTable || actedRetry.length !== 1 || !retriedOnce || kpiAfter === null || kpiAfter < 0.5 || namedMissing || fileBrainMissing) {
      return {
        ok: false,
        reason: 'c1-u1-rerun-infra-other-host-proof-failed',
        diff: JSON.stringify({ kpiBefore: r1.report.kpi, kpiAfter, sawRetryInTable, actedRetry, retriedOnce, namedMissing, fileBrainMissing, promptsCount: prompts.length }),
      };
    }

    recorder.event('c1-u1-rerun-infra-other-host-resolved', {
      seed: seedNum,
      sawRetryInTable,
      actedCount: actedRetry.length,
      kpiBefore: r1.report.kpi,
      kpiAfter,
      brainMissingCount: missingRows.filter(m => m.source === 'brain').length,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'run-doctor exposes retry-other-host in its closed table for infra gate failures and stops naming rerun-infra-other-host',
  run,
}];
