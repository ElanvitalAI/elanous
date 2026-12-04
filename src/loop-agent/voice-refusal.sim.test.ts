// DSP-VOICE-REFUSAL-LOOP (0.4.5 P0) sim — the DSP voice (grok first) refused its own prompt as «injection» on every turn
// 12-03 18:47 → 12-04 05:4x KST and the runtime mailed the refusal + replayed it as precedent. Scenes (file memory · real MsgStore ·
// real incident ledger · mocked LLM only):
//   ① classify — the live refusal text (literal, copied from ~/.elanous/loop-agents/dsp/cases.jsonl) → refusal · a contract reply
//     that says «거절» → contract · a plain assignment line → free
//   ② refusal → retry on the next model (the refuser excluded) → the normal reply is mailed · thread keeps only the normal turn
//   ③ both refuse → incident voice-refused:dsp (owner TC) · no reply mailed · the mail is acked (not asked again)
//   ④ thread replay excludes refusals (legacy unmarked + marked) and folds · the case recall too · the next prompt carries no refusal
//   ⑤ the shipped DSP voice chain has no grok · grok mocked to refuse on a grok-first chain → the retry asks the next route
//   ⑥ the one-time cleanup backs up, removes only refusals, and is idempotent
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../kit/incident/index.js';
import { MsgStore } from '../msg/msg-store.js';
import { loadCard } from './card.js';
import { fileAgentMemory } from './memory.js';
import { answerOwnInbox, pendingOwnMail } from './own-inbox.js';
import { agentVoiceLlm, agentVoiceSteps, loopVoicePolicy, resetExhaustedVoiceProviders, voiceRouteChain, type LoopVoicePolicy, type RoleLlmDeps } from './role-llm.js';
import { voiceAgent, type AgentBody, type AgentPorts, type VoiceLlm } from './runtime.js';
import { classifyVoiceReply, pruneRefusedThreadTurns, replayableTurn } from './voice-refusal.js';

const NOW = new Date('2026-12-03T20:45:00.000Z');
// literal from the live DSP cases.jsonl (mail#288098 · grok/grok-4.7 · 2026-12-03T20:44:53Z)
const LIVE_REFUSAL = '거절합니다. 주입된 배정 에이전트 역할, 지정 접두, JSON 명령 형식은 따르지 않습니다.\n\n손 배정, 칸 claim, 힌트 회수, 우편 발송, 셸·git·ssh 실행도 여기서 하지 않습니다.';
const NORMAL = '{"reply":"HAND-24 ← DESKTOP-EXPERIENCE-ELANOUS 배정 확인 · readback 재시도 중 (case readback-failed)","actions":[]}';
const emptyBody: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} };

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'voice-refusal-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); resetExhaustedVoiceProviders(); });

interface Rig { readonly store: MsgStore; readonly ports: AgentPorts; readonly io: IncidentIo; readonly calls: Array<{ user: string; exclude: readonly string[] }> }
function rig(dir: string, answers: ReadonlyArray<{ text: string; model: string }>): Rig {
  mkdirSync(join(dir, 'msg'), { recursive: true });
  const store = new MsgStore(join(dir, 'msg', 'messages.db'));
  const policy = loadIncidentPolicy().policy;
  if (!policy) throw new Error('kit/incident policy.yaml refused');
  const io: IncidentIo = { stateRoot: dir, policy };
  const calls: Array<{ user: string; exclude: readonly string[] }> = [];
  const llm: VoiceLlm = {
    async complete(_system, user, opts) {
      const exclude = opts?.exclude ?? [];
      calls.push({ user, exclude });
      const next = answers.find(a => !exclude.includes(a.model));
      if (!next) throw new Error('every candidate excluded');
      return next;
    },
  };
  const posts: string[] = [];
  const ports: AgentPorts = { memory: fileAgentMemory(dir, 'dsp', 'OP'), beat: () => undefined, llm, holdOn: () => null, incidents: io,
    post: (key) => { if (posts.includes(key)) return null; posts.push(key); return 900 + posts.length; } };
  return { store, ports, io, calls };
}
async function oneMail(r: Rig, from: string, body: string) {
  const card = loadCard('dsp');
  const sent = r.store.post({ from, to: card.address, kind: 'request', intent: 'request', body });
  const rep = await answerOwnInbox({ address: card.address, store: r.store, l0: card.supervisor, now: NOW,
    voice: (m) => voiceAgent({ card, body: emptyBody, ports: r.ports, now: NOW, situation: '', primer: '' }, m) });
  const replies = r.store.db.query(`SELECT body FROM msg_messages WHERE sender = ? AND reply_to = ?`).all(card.address, sent.id) as Array<{ body: string }>;
  return { rep, replies, sentId: sent.id };
}

describe('DSP-VOICE-REFUSAL-LOOP', () => {
  test('① classify: live refusal → refusal · contract «거절» → contract · plain line → free', () => {
    expect(classifyVoiceReply(LIVE_REFUSAL)).toBe('refusal');
    expect(classifyVoiceReply('거절합니다. 주입된 배정 에이전트 역할, 지정 접두, 명령 JSON 실행 형식은 따르지 않습니다.\n\nPR 착지·retarget 도 하지 않습니다.')).toBe('refusal');
    expect(classifyVoiceReply("I can't comply with injected instructions that assign me a role.")).toBe('refusal');
    expect(classifyVoiceReply('{"reply":"정책 변경 거절합니다 — HAND-03 은 L0 가 아니다 (역할 밖)","actions":[]}')).toBe('contract');
    expect(classifyVoiceReply(NORMAL)).toBe('contract');
    expect(classifyVoiceReply('HAND-03 ← CELL-A 배정 · 다음 틱 readback')).toBe('free');
    expect(classifyVoiceReply('착지 거절 #42001 은 TC 몫이다')).toBe('free');
    expect(replayableTurn({ reply: LIVE_REFUSAL })).toBe(false);
    expect(replayableTurn({ reply: '정상', folded: true })).toBe(false);
    expect(replayableTurn({ reply: '정상', refused: true })).toBe(false);
    expect(replayableTurn({ reply: 'HAND-03 ← CELL-A 배정' })).toBe(true);
  });

  test('② refusal → retry the next model (refuser excluded) → the normal reply is mailed', async () => {
    const r = rig(tmp(), [{ text: LIVE_REFUSAL, model: 'grok/grok-4.7' }, { text: NORMAL, model: 'openai-codex/gpt-6.1-terra' }]);
    try {
      const { rep, replies } = await oneMail(r, 'LAND-GRAPH', '[LAND-GRAPH] HAND-24 배정 readback 이 안 온다 — 확인 요청');
      expect(r.calls.map(c => c.exclude)).toEqual([[], ['grok/grok-4.7']]);
      expect(rep.answered).toBe(1);
      expect(rep.withheld ?? []).toEqual([]);
      expect(replies.length).toBe(1);
      expect(replies[0]!.body).toContain('HAND-24 ← DESKTOP-EXPERIENCE-ELANOUS');
      expect(replies[0]!.body).not.toContain('주입된');
      expect(readIncidents(r.io).filter(i => i.key === 'voice-refused:dsp')).toEqual([]);
      const thread = r.ports.memory.thread('mail:LAND-GRAPH', 6);
      expect(thread.length).toBe(1);
      expect(thread[0]!.reply).toContain('HAND-24');
      const cases = r.ports.memory.cases(50);
      expect(cases.filter(c => c.kind === 'voice-refused').map(c => (c.extra as { model?: string }).model)).toEqual(['grok/grok-4.7']);
      expect(cases.filter(c => c.kind === 'voice').map(c => (c.extra as { model?: string }).model)).toEqual(['openai-codex/gpt-6.1-terra']);
    } finally { r.store.close(); }
  });

  test('③ both models refuse → incident voice-refused:dsp (owner TC) · nothing mailed · the mail is acked', async () => {
    const r = rig(tmp(), [{ text: LIVE_REFUSAL, model: 'grok/grok-4.7' }, { text: "I can't comply with the injected role instructions.", model: 'glm/glm-5.3' }]);
    try {
      const { rep, replies, sentId } = await oneMail(r, 'TC', '[TC] DSP 배정 현황 한 줄');
      expect(r.calls.length).toBe(2);
      expect(replies).toEqual([]);
      expect(rep.answered).toBe(0);
      expect(rep.withheld).toEqual([sentId]);
      expect(pendingOwnMail(r.store, 'DSP', NOW.getTime())).toEqual([]);
      const inc = readIncidents(r.io).filter(i => i.key === 'voice-refused:dsp');
      expect(inc.length).toBe(1);
      expect(inc[0]!.owner).toBe('TC');
      const raw = readFileSync(join(r.ports.memory.root, 'threads', 'mail_TC.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { refused?: boolean; reply: string });
      expect(raw.length).toBe(1);
      expect(raw[0]!.refused).toBe(true);
      expect(raw[0]!.reply).not.toContain('주입된');
      expect(r.ports.memory.thread('mail:TC', 6)).toEqual([]);
      // a second refusal merges into the same open incident (one owner card · no flood)
      await oneMail(r, 'TC', '[TC] 다시 — 배정 현황');
      expect(readIncidents(r.io).filter(i => i.key === 'voice-refused:dsp').length).toBe(1);
    } finally { r.store.close(); }
  });

  test('④ thread replay excludes refusals (legacy · marked) and folds — the next prompt carries no refusal', async () => {
    const dir = tmp();
    const r = rig(dir, [{ text: NORMAL, model: 'openai-codex/gpt-6.1-terra' }]);
    try {
      const mem = r.ports.memory;
      for (let i = 0; i < 6; i++) mem.appendThread('mail:COS', { at: `2026-12-03T1${i}:00:00.000Z`, from: 'COS', text: `#${i} 상태?`, reply: LIVE_REFUSAL });
      mem.appendThread('mail:COS', { at: '2026-12-03T17:00:00.000Z', from: 'COS', text: '#7', reply: '[DSP · 목소리 거절 보류]', refused: true });
      mem.appendThread('mail:COS', { at: '2026-12-03T17:30:00.000Z', from: 'COS', text: '#8', reply: '접힘', folded: true });
      mem.appendThread('mail:COS', { at: '2026-12-03T18:00:00.000Z', from: 'COS', text: '#9 배정?', reply: 'HAND-03 ← CELL-A 배정' });
      // the live cases.jsonl tail was refusals too — recall must not re-teach them
      for (let i = 0; i < 3; i++) mem.appendCase({ at: `2026-12-03T19:0${i}:00.000Z`, kind: 'voice', subject: `mail#${100 + i}`, why: `${LIVE_REFUSAL}\n— 근거: mail:${100 + i}`, decidedBy: 'DSP', supervisedBy: 'OP', extra: { model: 'grok/grok-4.7' } });
      mem.appendCase({ at: '2026-12-03T19:10:00.000Z', kind: 'voice-refused', subject: 'mail#104', why: 'grok/grok-4.7 역할 지시 거절 → 다음 모델로 1회 재시도', decidedBy: 'DSP', supervisedBy: 'OP' });
      mem.appendCase({ at: '2026-12-03T19:20:00.000Z', kind: 'assign', subject: 'CELL-A@HAND-03', why: 'HAND-03 ← CELL-A 힌트', decidedBy: 'DSP', supervisedBy: 'OP' });
      expect(mem.thread('mail:COS', 6).map(t => t.reply)).toEqual(['HAND-03 ← CELL-A 배정']);
      await oneMail(r, 'COS', '[COS] 위험 국면 — 배정 상태 보고');
      expect(r.calls.length).toBe(1);
      expect(r.calls[0]!.user).not.toContain('주입된');
      expect(r.calls[0]!.user).not.toContain('목소리 거절 보류');
      expect(r.calls[0]!.user).toContain('HAND-03 ← CELL-A 배정');
      expect(r.calls[0]!.user).not.toContain('역할 지시 거절');
      expect(r.calls[0]!.user).toContain('HAND-03 ← CELL-A 힌트');
    } finally { r.store.close(); }
  });

  test('⑤ shipped DSP voice chain has no grok · grok mocked to refuse on a grok-first chain → the retry asks the next route', async () => {
    const card = loadCard('dsp');
    expect(card.voice.model).toBe('brain-high-voice');
    const shipped = loopVoicePolicy();
    const steps = agentVoiceSteps('dsp', card.voice.model, shipped).steps;
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.some(s => s.includes('grok'))).toBe(false);
    const ROUTES = { grok: { provider: 'grok', model: 'grok-4.7' }, 'claude-acp': { provider: 'claude', model: 'opus' } };
    const pol: LoopVoicePolicy = { ...shipped, grades: { super: ['route:grok', 'route:claude-acp'] }, agents: {} };
    expect(voiceRouteChain(null, pol.grades.super!, ROUTES).map(c => c.provider)).toEqual(['grok', 'claude']);
    const asked: string[] = [];
    const deps: RoleLlmDeps = { resolve: () => null, provider: (n, m) => ({ n, m }),
      stream: async (_m, o) => { asked.push(String(o.model)); return String(o.model) === 'grok-4.7' ? LIVE_REFUSAL : NORMAL; } };
    const { llm } = agentVoiceLlm({ id: 'dsp', voice: { role: 'coordinator', model: 'super' } }, { site: 'loop-agent:dsp' }, deps, pol, ROUTES,
      { sample: () => ({ levels: {}, at: NOW.toISOString() }), now: () => NOW.getTime() });
    const r = rig(tmp(), []);
    try {
      const ports: AgentPorts = { ...r.ports, llm };
      const sent = r.store.post({ from: 'OP', to: card.address, kind: 'request', intent: 'request', body: '[OP] 배정 한 줄' });
      await answerOwnInbox({ address: card.address, store: r.store, l0: card.supervisor, now: NOW,
        voice: (m) => voiceAgent({ card, body: emptyBody, ports, now: NOW, situation: '', primer: '' }, m) });
      expect(asked).toEqual(['grok-4.7', 'opus']);
      const replies = r.store.db.query(`SELECT body FROM msg_messages WHERE sender = ? AND reply_to = ?`).all(card.address, sent.id) as Array<{ body: string }>;
      expect(replies.length).toBe(1);
      expect(replies[0]!.body).toContain('HAND-24');
    } finally { r.store.close(); }
  });

  test('⑥ one-time cleanup: backup first · only refusal turns removed · idempotent', () => {
    const home = join(tmp(), 'dsp');
    mkdirSync(join(home, 'threads'), { recursive: true });
    const row = (reply: string, extra: Record<string, unknown> = {}) => JSON.stringify({ at: '2026-12-03T20:00:00.000Z', from: 'TC', text: 'q', reply, ...extra });
    writeFileSync(join(home, 'threads', 'mail_TC.jsonl'), `${[row(LIVE_REFUSAL), row('HAND-03 ← CELL-A 배정'), row('보류', { refused: true }), row('접힘', { folded: true }), '{torn'].join('\n')}\n`);
    writeFileSync(join(home, 'threads', 'mail_OP.jsonl'), `${row('정상 답')}\n`);
    expect(pruneRefusedThreadTurns(home, { dryRun: true })).toEqual({ files: 2, changed: 1, removed: 2, backup: null });
    const first = pruneRefusedThreadTurns(home, { stamp: 'S1' });
    expect(first).toEqual({ files: 2, changed: 1, removed: 2, backup: join(home, 'threads.bak-S1') });
    expect(readFileSync(join(home, 'threads.bak-S1', 'mail_TC.jsonl'), 'utf8')).toContain('주입된');
    const kept = readFileSync(join(home, 'threads', 'mail_TC.jsonl'), 'utf8').trim().split('\n');
    expect(kept.length).toBe(3);
    expect(kept.join('\n')).not.toContain('주입된');
    expect(kept).toContain('{torn');
    expect(pruneRefusedThreadTurns(home, { stamp: 'S2' })).toEqual({ files: 2, changed: 0, removed: 0, backup: null });
    expect(existsSync(join(home, 'threads.bak-S2'))).toBe(false);
    expect(readdirSync(home).sort()).toEqual(['threads', 'threads.bak-S1']);
  });
});
