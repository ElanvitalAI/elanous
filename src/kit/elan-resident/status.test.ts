import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanStatusLines, residentElanRows } from './status.js';
import { withElanOrgans, fileReceipt } from './index.js';
import { loadCard } from '../../loop-agent/card.js';
import type { AgentBody, BodyCtx } from '../../loop-agent/runtime.js';

test('ELAN-STATUS: one row per agent.yaml with elan: · brain trail · KPI line · contract act · stall-elan accountability fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-status-'));
  const agents = join(root, 'graphs'); const state = join(root, 'state');
  const put = (p: string, s: string): void => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, s); };
  put(join(agents, 'dsp', 'agent.yaml'), 'id: dsp\nelan:\n  brain: { model: brain-high }\n');
  put(join(agents, 'run-doctor', 'agent.yaml'), 'id: run-doctor\nelan:\n  brain: { model: brain-high }\n');
  put(join(agents, 'plain', 'agent.yaml'), 'id: plain\n');
  put(join(agents, '_templates', 'agent.yaml'), 'elan: {}\n');
  const dsp = join(state, 'loop-agents', 'dsp');
  put(join(dsp, 'elan-brain.jsonl'), '{"at":"2026-12-03T11:00:00.000Z","model":"claude/opus","picks":[],"trail":["openai-codex/gpt-6.1-terra: failed timeout"]}\n');
  put(join(dsp, 'last-tick.json'), '{"at":"2026-12-03T11:20:00.000Z","kpiLine":"idle_hands_with_ready_cells 4 손 (목표 ≤ 0) 위반"}');
  put(join(dsp, 'elan-contract.json'), '{"at":"2026-12-03T11:20:00.000Z","agent":"dsp","build":"4507362b34","kpi":{"defects":0,"silence":0,"blind":0,"missing_organs":1,"actions":2,"unobservable":0},"records":[{"kind":"action","kpi":"idle_hands_with_ready_cells","organ":"assign","target":"SIM-DOCS@HAND-01","via":"rules"}]}');
  const rd = join(state, 'loop-agents', 'run-doctor');
  put(join(rd, 'elan-brain.jsonl'), '{"at":"2026-12-03T11:10:00.000Z","model":null,"blocked":"every step skipped","picks":[]}\n');
  put(join(rd, 'kpi-accountability.jsonl'), '{"at":"2026-12-03T11:00:00.000Z","kpi":"old","verdict":"met"}\n{"at":"2026-12-03T11:30:00.000Z","kpi":"stalled_hands_over_10m","verdict":"action","refs":["restart-hand:stall:HAND-01","restart-hand:stall:HAND-03"]}\n');

  const rows = residentElanRows(state, agents, parse);
  expect(rows.map(r => r.agent)).toEqual(['dsp', 'run-doctor']);
  expect(rows[0]).toEqual({
    agent: 'dsp', brainDeclared: 'brain-high', brainModel: 'claude/opus', brainRuntime: null, brainAt: '2026-12-03T11:00:00.000Z',
    brainWhy: 'openai-codex/gpt-6.1-terra: failed timeout', tickAt: '2026-12-03T11:20:00.000Z',
    kpi: 'idle_hands_with_ready_cells 4 손 (목표 ≤ 0) 위반', last: 'act assign SIM-DOCS@HAND-01 (rules)',
    contract: 'defects 0 (silence 0 · blind 0) · missing 1 · unobservable 0 · acts 2 · build 4507362b @11:20Z',
  });
  expect([rows[1]!.brainModel, rows[1]!.brainWhy, rows[1]!.last, rows[1]!.contract]).toEqual([
    null, 'blocked: every step skipped', 'stalled_hands_over_10m → action restart-hand:stall:HAND-01 (+1)', null]);
  const lines = elanStatusLines(rows, Date.parse('2026-12-03T11:30:00.000Z'));
  expect(lines[0]).toBe('dsp         brain brain-high → claude/opus (30m)  tick 10m  idle_hands_with_ready_cells 4 손 (목표 ≤ 0) 위반');
  expect(lines).toContain('run-doctor  brain brain-high → blocked (20m)  tick —  KPI —');
});


test('ELAN-STATUS: observation defects are shown when present', () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-observation-status-'));
  const agents = join(root, 'agents'); const state = join(root, 'state');
  mkdirSync(join(agents, 'dsp'), { recursive: true });
  mkdirSync(join(state, 'loop-agents', 'dsp'), { recursive: true });
  writeFileSync(join(agents, 'dsp', 'agent.yaml'), 'elan: {}');
  writeFileSync(join(state, 'loop-agents', 'dsp', 'elan-contract.json'), JSON.stringify({
    at: '2026-12-03T11:20:00.000Z', build: '12345678',
    kpi: { defects: 1, silence: 0, blind: 0, observation_defects: 1, missing_organs: 0, unobservable: 1, actions: 0 },
  }));
  expect(residentElanRows(state, agents, parse)[0]!.contract).toBe(
    'defects 1 (silence 0 · blind 0 · observation 1) · missing 0 · unobservable 1 · acts 0 · build 12345678 @11:20Z',
  );
});

test('ELAN-STATUS: runtime is exposed in rows and human output', () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-runtime-'));
  const agents = join(root, 'agents'); const state = join(root, 'state');
  mkdirSync(join(agents, 'dsp'), { recursive: true });
  mkdirSync(join(state, 'loop-agents', 'dsp'), { recursive: true });
  writeFileSync(join(agents, 'dsp', 'agent.yaml'), 'elan: {brain: {model: "claude:opus"}}');
  writeFileSync(join(state, 'loop-agents', 'dsp', 'elan-brain.jsonl'), '{"at":"2026-12-03T11:00:00.000Z","model":"claude:opus","runtime":"acp:claude"}\n');
  const rows = residentElanRows(state, agents, parse);
  expect(JSON.parse(JSON.stringify(rows))[0].brainRuntime).toBe('acp:claude');
  expect(elanStatusLines(rows, Date.parse('2026-12-03T11:30:00.000Z'))[0]).toBe('dsp         brain claude:opus → claude:opus [acp:claude] (30m)  tick —  KPI —');
});


test('a brain turn persists its answering runtime into status', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-receipt-'));
  const agents = join(root, 'agents');
  mkdirSync(join(agents, 'dsp'), { recursive: true });
  writeFileSync(join(agents, 'dsp', 'agent.yaml'), 'elan: {brain: {model: brain-high}}');
  const toy: AgentBody = {
    observe: () => ({ kpi: 0, subjects: [], facts: [], elan: { demand: 2, demandLine: 'demand 2', choices: [{ action: 'fix', target: 'A', why: 'test' }] } }),
    plan: () => [], actions: {},
  };
  const body = withElanOrgans(toy, { selfCheck: { afterMin: 10 }, brain: { model: 'brain-high', perHourMax: 1, timeoutSec: 30, picksMax: 2 } }, { // 출처: #42342 literal test fixture (ELAN-BRAIN-VIA-ACP-ONLY)
    agentId: 'dsp', existence: 'test', receipt: fileReceipt(root, 'dsp'),
    brain: () => ({ complete: async () => ({ text: '{"picks":[]}', model: 'claude/opus', runtime: 'role-llm' }) }),
  });
  const state = { acted: {} };
  const ctx = (at: string) => ({ now: new Date(at), card: loadCard('dsp'), state, recall: null, level: 'live' }) as unknown as BodyCtx;
  await body.observe(ctx('2026-12-03T11:00:00.000Z'));
  await body.observe(ctx('2026-12-03T11:11:00.000Z'));
  const rows = residentElanRows(root, agents, parse);
  expect(rows[0]!.brainRuntime).toBe('role-llm');
  expect(elanStatusLines(rows, Date.parse('2026-12-03T11:30:00.000Z'))[0]).toBe('dsp         brain brain-high → claude/opus [role-llm] (19m)  tick —  KPI —');
});
