// TRIGGER-STEWARD-MULTILANE 3차 · AUD 사건 수리 장면 (12-17 02:07~03:22Z).
// S: 감독 감사관(AUD)이 멈춘 trigger-steward 를 refire 하고 주인 카드를 OP 에 올렸다 — 사례 행은 «OP 카드 #0 · msg:0».
//    같은 시각 trigger-steward 는 매 줄 «loop:trigger-steward has no registered voice» 로 거절당했고, 틱 exception 의 이유는
//    레시피가 /dev/null 로 버려 아무 데도 없었다.
// 장면: ① 우편 행이 안 생긴 카드(OP 기계 요약 보관)는 «digest:<행>» 으로 답한다 — msg:0 아님 ② 목소리 없음 거절은 자기 선언을
//    한 번 쓰고 그 줄을 한 번 더 말한다 · 다른 거절은 건드리지 않는다 ③ 틱 레시피는 출력·에러를 상태 루트 로그에 남긴다.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { postedRef } from '../../loop-agent/live.js';
import { agentHome, fileAgentMemory } from '../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../loop-agent/v3/graph-body.js';
import { cardLabel, createFleetAuditBody, type FleetAuditDeps } from '../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading } from '../fleet-audit/index.js';
import { seedAgent } from '../../ux-sim/sim-world/supervisors/fleet-audit.js';
import { elsSpeaker, isNoVoiceRefusal, type ElsAsk } from '../../loop-agent/speak.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const settle = () => new Promise(r => setTimeout(r, 20));
const speakRows = (root: string, id: string) => {
  try { return readFileSync(join(root, 'loop-agents', id, 'speak.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, string>); } catch { return []; }
};

test('an unreadable fleet member does not prevent another member from being audited', async () => {
  const stateRoot = tmp('aud-read-isolation-');
  const now = Date.parse('2026-12-29T23:17:24.237Z');
  for (const id of ['steward-mail', 'other-job'])
    seedAgent(stateRoot, { id, l0: 'OP', tickAgoMin: 1, kpiOk: false, breachAgoMin: 130 }, now);
  let fail = true;
  const deps: FleetAuditDeps = {
    members: () => ['steward-mail', 'other-job'].map(id => ({ id, l0: 'OP', trigger: null, cadenceMin: 30 })),
    reading: (member, at, window) => {
      if (member.id === 'steward-mail' && fail) throw new Error('injected read failure');
      return readFleetReading(stateRoot, member, at, window);
    },
    refire: () => ({ ok: false, line: 'no trigger' }), post: () => 1, bus: () => 'posted', notify: () => true,
  };
  const card = readGraphBody('supervisor-auditor-agent').card;
  const body = createFleetAuditBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => 1, beat: () => {} };
  const tick = (at: number) => tickAgent(card, body, ports, new Date(at), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
  const first = await tick(now);
  expect(first.acted).toContain('owner-card:other-job');
  expect(first.kpi).toBe(null);
  expect(first.kpiOk).toBe(null);
  fail = false;
  const recovered = await tick(now + 60_000);
  expect(recovered.acted).toContain('owner-card:steward-mail');
});

test('S1 우편 행이 안 생긴 카드(OP 기계 요약 보관)는 digest:<행> — «카드 #0 · msg:0» 이 아니다', () => {
  expect(postedRef({ id: 0, digested: 41 })).toBe('digest:41');
  expect(postedRef({ id: 417001 })).toBe(417001);
  expect(postedRef({ id: 0 })).toBe(0); // 보관 행 없이 0 = 그대로(가리는 것 없음)
  // 저장소가 id 0 을 돌려주는 곳은 모두 «보관(digested)» 꼴이다(OP 기계 요약 · 읽는 몸 없음 보관 · requestId 보관) — 그 행이 답
  const src = readFileSync(join(import.meta.dir, '../../msg/msg-store.ts'), 'utf8');
  const zeroReturns = src.split('\n').filter(l => /return \{ id: 0,|: \{ id: 0,/u.test(l));
  expect(zeroReturns).not.toEqual([]);
  for (const l of zeroReturns) expect(l).toContain('digested:');
});

test('S2 «no registered voice» 거절 → 자기 목소리 선언 한 번 ⊕ 같은 줄 한 번 더 · 거절 행 0', async () => {
  const root = tmp('aud-voice-');
  let voiced = false; let registers = 0; const said: string[] = [];
  const ask: ElsAsk = async (req) => {
    said.push(String(req.channel));
    return voiced ? { exitCode: 0, message: '{}' } : { exitCode: 1, message: 'els channel: loop:trigger-steward has no registered voice (els channel voice trigger-steward -- …)' };
  };
  const speak = elsSpeaker(root, 'trigger-steward', ask, ['loop:trigger-steward', 'ws:supervisors'], () => { registers++; voiced = true; });
  speak('[감독 교정 · trigger-steward] 행동 1');
  await settle();
  expect(registers).toBe(1);
  expect(said.length).toBe(4); // 두 채널 × (거절 1 ⊕ 다시 1)
  expect(speakRows(root, 'trigger-steward').filter(r => r.refused)).toEqual([]);
  speak('둘째 줄'); await settle();
  expect(registers).toBe(1); // 이미 선언 — 다시 쓰지 않는다
  expect(said.length).toBe(6);
});

test('S3 선언 쓰기 실패 = voice-register-failed 한 행 ⊕ 원래 거절 행 · 다른 거절(cap)은 선언을 건드리지 않는다', async () => {
  const root = tmp('aud-voice-fail-');
  const noVoice = 'loop:x has no registered voice (els channel voice x -- …)';
  const speak = elsSpeaker(root, 'x', async () => ({ exitCode: 1, message: noVoice }), ['loop:x'], () => { throw new Error('els dir read-only'); });
  speak('줄'); await settle();
  const rows = speakRows(root, 'x').filter(r => r.refused);
  expect(rows.map(r => r.refused)).toEqual(['voice-register-failed', 'error']);
  speak('줄2'); await settle();
  expect(speakRows(root, 'x').filter(r => r.refused === 'voice-register-failed').length).toBe(1); // 실패도 한 번만 기록

  const root2 = tmp('aud-voice-cap-'); let registers = 0;
  const speak2 = elsSpeaker(root2, 'y', async () => ({ exitCode: 1, message: JSON.stringify({ refused: 'cap', message: 'room cap' }) }), ['ws:supervisors'], () => { registers++; });
  speak2('줄'); await settle();
  expect(registers).toBe(0);
  expect(speakRows(root2, 'y').filter(r => r.refused).map(r => r.refused)).toEqual(['cap']);
  expect(isNoVoiceRefusal(noVoice)).toBe(true);
  expect(isNoVoiceRefusal('{"refused":"cap"}')).toBe(false);
});

test('S4 틱 레시피 = 출력·에러를 상태 루트 로그에 · /dev/null 로 버리지 않는다(memory-steward 꼴)', () => {
  const recipes = parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
  const cmd = recipes['trigger-steward-agent-tick']!.command;
  expect(cmd).not.toContain('/dev/null');
  expect(cmd).toContain('>>"$HOME/.elanous/loop-agents/trigger-steward/tick.log" 2>&1');
  expect(cmd).toContain('{\\"outcome\\":\\"ok\\"}');
});

test('S5 (r1 should 1) AUD owner-card 이 요약함 보관(digest:41)으로 답하면 사례 행 ref = digest:41 · 줄 = «요약함 보관» — msg:0 도 «#digest» 도 아님', async () => {
  const stateRoot = tmp('aud-owner-digest-');
  const T = Date.parse('2026-12-17T03:22:00Z');
  seedAgent(stateRoot, { id: 'sim-trigger-steward', l0: 'OP', tickAgoMin: 4, kpiOk: false, breachAgoMin: 130,
    journal: [1, 2, 3].map(i => ({ status: 'refused' as const, what: 'record: 권한 밖 행동', agoMin: 5 * i })) }, T);
  const posted: string[] = [];
  const post = (key: string) => { posted.push(key); return key.startsWith('fleet-audit:owner-card:') ? 'digest:41' : posted.length; };
  const deps: FleetAuditDeps = {
    members: () => [{ id: 'sim-trigger-steward', l0: 'OP', trigger: null, cadenceMin: 30 }],
    reading: (m, now, windowMin) => readFleetReading(stateRoot, m, now, windowMin),
    refire: () => ({ ok: false, line: 'no registry' }), post, bus: () => 'posted', notify: () => true,
  };
  const card = readGraphBody('supervisor-auditor-agent').card;
  const body = createFleetAuditBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'supervisor-auditor', card.supervisor), post: (k, to, b, kind = 'request') => post(k) as number | string | null, beat: () => {} };
  const r = await tickAgent(card, body, ports, new Date(T), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
  expect(r.acted).toContain('owner-card:sim-trigger-steward');
  const cases = readFileSync(join(agentHome(stateRoot, 'supervisor-auditor'), 'cases.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; subject: string; why: string; refs?: string[] });
  const row = cases.find(c => c.kind === 'act' && c.subject === 'owner-card:sim-trigger-steward')!;
  expect(row.refs).toEqual(['digest:41']);
  expect(row.why).toContain('카드 요약함 보관(digest:41');
  expect(row.why).not.toContain('#0');
  expect([cardLabel(41), cardLabel('digest:41')]).toEqual(['#41', 'digest:41']);   // 표기: 우편 행 = #N · 보관 = 그대로
});
