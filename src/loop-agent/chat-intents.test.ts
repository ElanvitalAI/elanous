// ELS-LOOP-AGENT-CHAT — the chat layer in front of every loop agent's voice: sentence → intent (pure), proposal cards that
// change nothing until approved, approval by the agent's L0 ⊕ HQ ⊕ OP panes ⊕ a person's terminal only, stale cards fail
// instead of overwriting, and «왜 실패» answered from the journal. Expectations are independent literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleChat, listProposals, parseChatIntent, setPolicy, type ChatDeps, type ChatInput } from './chat-intents.js';
import { appendJournal, readJournal, REASON_MISSING } from './journal.js';
import { fileAgentMemory } from './memory.js';
import { agentOverlayPath } from './v3/agent-overlay.js';
import { lintAgentDir } from './v3/agent-yaml.js';
import { lintSupervisor } from './v3/supervisor.js';
import { genGoalYaml } from './v3/card-gen.js';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'chat-intents-')); dirs.push(d); return d; };

describe('parseChatIntent', () => {
  test('the sentences people type', () => {
    expect(parseChatIntent('@run-supervisor 정책: stale_record_min 90 → 60')).toEqual({ kind: 'policy', key: 'stale_record_min', from: 90, to: 60 });
    expect(parseChatIntent('정책: cooldown_min 을 30 으로')).toEqual({ kind: 'policy', key: 'cooldown_min', from: null, to: 30 });
    expect(parseChatIntent('정책: cooldown_min을 30분으로')).toEqual({ kind: 'policy', key: 'cooldown_min', from: null, to: 30 });
    expect(parseChatIntent('policy: max_per_tick = 2')).toEqual({ kind: 'policy', key: 'max_per_tick', from: null, to: 2 });
    expect(parseChatIntent('정책: 오래된 기록을 60으로')).toMatchObject({ kind: 'bad', what: 'policy' });
    expect(parseChatIntent('정책: cooldown_min 을 길게')).toMatchObject({ kind: 'bad', what: 'policy' });
    expect(parseChatIntent('팩: providers.openai-codex.accounts.team.credits 를 until_reset 으로')).toEqual({ kind: 'pack', pack: 'llm-accounts', path: ['providers', 'openai-codex', 'accounts', 'team', 'credits'], from: undefined, to: 'until_reset' });
    expect(parseChatIntent('팩: llm-accounts providers.grok.weekly_cap_percent 70 -> 60')).toEqual({ kind: 'pack', pack: 'llm-accounts', path: ['providers', 'grok', 'weekly_cap_percent'], from: 70, to: 60 });
    expect(parseChatIntent('@autopsy 기억해: 셀 예산이 다 차면 → 다음 날로 미룬다')).toEqual({ kind: 'remember', store: 'knowhow', text: '셀 예산이 다 차면 → 다음 날로 미룬다' });
    expect(parseChatIntent('교훈: 같은 head 재발사는 한 번만')).toEqual({ kind: 'remember', store: 'lesson', text: '같은 head 재발사는 한 번만' });
    expect(parseChatIntent('@guardian 승인 P-00ab12')).toEqual({ kind: 'decide', approve: true, pid: 'P-00ab12' });
    expect(parseChatIntent('승인 P-00ab12 (ack)')).toEqual({ kind: 'decide', approve: true, pid: 'P-00ab12' });
    expect(parseChatIntent('거절')).toEqual({ kind: 'decide', approve: false, pid: null });
    expect(parseChatIntent('@run-supervisor 왜 실패했어?')).toEqual({ kind: 'why-failed' });
    expect(parseChatIntent('@run-supervisor 지금 뭐 해?')).toBeNull();
    expect(parseChatIntent('@guardian 오늘 뭐 했어?')).toEqual({ kind: 'today' });
    expect(parseChatIntent('오늘 작업 내역 보여줘')).toEqual({ kind: 'today' });
    expect(parseChatIntent('오늘 컷은 몇 시야?')).toBeNull();
    expect(parseChatIntent('승인 요청 절차가 뭐야?')).toBeNull();
  });
  test('setPolicy edits one line and keeps the comment', () => {
    const y = 'policies:   # tier ①\n  a_min: 90   # keep me\n  b: { fact: x, default: 3 }\nkpis: []\n';
    expect(setPolicy(y, 'a_min', 60)).toEqual({ text: 'policies:   # tier ①\n  a_min: 60   # keep me\n  b: { fact: x, default: 3 }\nkpis: []\n', before: '  a_min: 90   # keep me', after: '  a_min: 60   # keep me', was: 90 });
    expect(setPolicy(y, 'b', 5)).toBeNull(); // a fact-read value is not overwritten by a number
    expect(setPolicy(y, 'kpis', 1)).toBeNull();
  });
});

const FIXTURE = join(import.meta.dir, '..', 'ux-sim', 'sim-world', 'supervisors', 'fixtures', 'run-supervisor');
const AGENT_YAML = (v: number): string => readFileSync(join(FIXTURE, 'agent.yaml'), 'utf8').replace(/^ {2}stale_record_min: \d+/mu, `  stale_record_min: ${v}`);

function rig() {
  const root = tmp();
  const agentDir = join(root, 'agents', 'run-supervisor'); mkdirSync(agentDir, { recursive: true });
  for (const f of ['agent.yaml', 'soul.md', 'knowhow.md']) writeFileSync(join(agentDir, f), readFileSync(join(FIXTURE, f), 'utf8'));
  writeFileSync(join(agentDir, 'agent.yaml'), AGENT_YAML(90));
  const compiled = lintAgentDir(agentDir, { overlayPath: false }).compiled;
  if (!compiled) throw new Error('invalid supervisor fixture');
  const goalYaml = genGoalYaml(compiled);
  if (goalYaml === null) throw new Error('supervisor fixture has no goal');
  writeFileSync(join(agentDir, 'goal.yaml'), goalYaml);
  const pack = parseYaml(readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'policies', 'llm', 'accounts.yaml'), 'utf8'));
  delete pack.claude; delete pack.agy;
  const packPath = join(root, 'llm-accounts.yaml');
  writeFileSync(packPath, stringifyYaml(pack));
  const mem = fileAgentMemory(join(root, 'state'), 'run-supervisor', 'TC');
  let n = 0; const registered: string[] = [];
  const deps: ChatDeps = {
    agent: 'run-supervisor', agentOverlay: agentOverlayPath(join(root, 'state'), 'run-supervisor'), mem, approvers: new Set(['TC', 'OP', 'CLAUDE-OP', 'CEO']), supervisor: 'TC', agentDir, triggersDir: join(import.meta.dir, '..', '..', 'graphs', 'triggers'),
    packPath, overlayPath: join(root, 'state', 'resource-facts', 'llm-accounts.yaml'),
    afterPolicyWrite: (a) => { registered.push(a); return { ok: true, line: 'ok' }; }, now: new Date('2026-11-27T12:50:00Z'), newPid: () => `P-00000${n++}`,
  };
  const say = (text: string, from: ChatInput['from'] = { role: 'operator' }, messageId = `cm-${n + 10}-aaaaaa`) => handleChat({ text, from, channel: 'ws:supervisors', messageId }, deps);
  return { root, agentDir, mem, deps, registered, say };
}

describe('proposal cards', () => {
  test('policy: nothing written until approved · a hand seat cannot approve · TC (the L0) can · lands in the live overlay, the shipped agent.yaml never changes · audit row', () => {
    const r = rig();
    const card = r.say('정책: stale_record_min 90 → 60')!;
    expect(card.evidence[0]).toBe('proposal:P-000000');
    expect(card.text).toContain('- policies.stale_record_min: 90 [agent.yaml]');
    expect(card.text).toContain('+ policies.stale_record_min: 60 [overlay]');
    expect(existsSync(r.deps.agentOverlay)).toBe(false);
    expect(r.say('승인 P-000000', { role: 'hand', pane: 'p3', seat: 'HAND-P3' })!.text).toContain('HAND-P3 는 run-supervisor 의 L0·HQ 가 아니다');
    expect(existsSync(r.deps.agentOverlay)).toBe(false);
    const done = r.say('승인 P-000000', { role: 'seat', seat: 'TC' })!;
    expect(done.actions).toEqual(['apply:policy']);
    expect(readFileSync(join(r.agentDir, 'agent.yaml'), 'utf8')).toBe(AGENT_YAML(90));
    expect(readFileSync(r.deps.agentOverlay, 'utf8')).toContain('policies:\n  stale_record_min: 60\n');
    const seen = lintAgentDir(r.agentDir, { triggersDir: r.deps.triggersDir, overlayPath: r.deps.agentOverlay });
    expect([seen.ok, seen.compiled?.policies.stale_record_min, seen.overlay?.keys]).toEqual([true, 60, ['stale_record_min']]);
    expect(lintAgentDir(r.agentDir, { triggersDir: r.deps.triggersDir, overlayPath: false }).compiled?.policies.stale_record_min).toBe(90);
    expect(r.registered).toEqual(['run-supervisor']);
    const rows = readJournal(r.mem.root, Date.parse('2026-11-27T00:00:00Z'), Date.parse('2026-11-28T00:00:00Z'));
    expect(rows.map(x => [x.action, x.target, x.before, x.after, x.by, x.undo])).toEqual([['chat-policy', 'policies.stale_record_min', '90', '60', 'TC', 'eln loop agent run-supervisor overlay rm stale_record_min']]);
    expect(rows[0]!.evidence.filter(e => e.startsWith('diff:'))).toHaveLength(1);
    // a second change of the same key reads the overlay value as «now» and its undo is a sentence back to it
    const again = r.say('정책: stale_record_min 60 → 45')!;
    expect(again.text).toContain('- policies.stale_record_min: 60 [overlay]');
    r.say('승인', { role: 'op', pane: 'p-op' });
    expect(readFileSync(r.deps.agentOverlay, 'utf8')).toContain('stale_record_min: 45');
    expect(readJournal(r.mem.root, Date.parse('2026-11-27T00:00:00Z'), Date.parse('2026-11-28T00:00:00Z')).map(x => x.undo)).toEqual(['eln loop agent run-supervisor overlay rm stale_record_min', '정책: stale_record_min 45 → 60']);
  });

  test('policy refusals: unknown key lists the keys · a wrong «from» names the real value · a stale card fails, never overwrites', () => {
    const r = rig();
    expect(r.say('정책: nope_min 1 → 2')!.text).toContain('있는 키: zombie_runs_max, max_per_tick');
    expect(r.say('정책: stale_record_min 45 → 60')!.text).toContain('지금 stale_record_min 는 90 [agent.yaml] 다');
    r.say('정책: stale_record_min 90 → 60');
    mkdirSync(join(r.deps.agentOverlay, '..'), { recursive: true });
    writeFileSync(r.deps.agentOverlay, 'policies:\n  stale_record_min: 75\n'); // someone changed it meanwhile
    expect(r.say('승인')!.text).toContain('적용 실패 — policies.stale_record_min 가 제안 뒤에 바뀌었다 (지금 75)');
    expect(readFileSync(r.deps.agentOverlay, 'utf8')).toBe('policies:\n  stale_record_min: 75\n');
    expect(listProposals(r.mem).map(p => p.status)).toEqual(['failed']);
  });

  test('overlay loader: a broken overlay is ignored with a warning (never half-applied) · goal.yaml parity is judged on the shipped file', () => {
    const r = rig();
    mkdirSync(join(r.deps.agentOverlay, '..'), { recursive: true });
    const lint = (): ReturnType<typeof lintAgentDir> => lintAgentDir(r.agentDir, { triggersDir: r.deps.triggersDir, overlayPath: r.deps.agentOverlay });
    writeFileSync(r.deps.agentOverlay, 'policies:\n  stale_record_min: 60\n  nope_min: 3\n');
    expect([lint().compiled?.policies.stale_record_min, lint().overlay, lint().warnings.some(w => w.includes('policies.nope_min: not a numeric policy'))]).toEqual([90, undefined, true]);
    writeFileSync(r.deps.agentOverlay, 'policies:\n  stale_record_min: soon\n');
    expect([lint().compiled?.policies.stale_record_min, lint().warnings.some(w => w.includes('must be a number'))]).toEqual([90, true]);
    writeFileSync(r.deps.agentOverlay, 'wake: {}\npolicies:\n  stale_record_min: 60\n');
    expect(lint().warnings.some(w => w.includes('only policies: may be overlaid'))).toBe(true);
    writeFileSync(r.deps.agentOverlay, 'policies:\n  max_per_tick: 1\n');
    const root = join(r.agentDir, '..');
    const sup = lintSupervisor('run-supervisor', root, { parity: true, overlayPath: r.deps.agentOverlay });
    expect([sup.ok, sup.compiled?.policies.max_per_tick, sup.overlay?.keys]).toEqual([true, 1, ['max_per_tick']]);
    // the trigger shim tree is not under this root: a sim copy reads no overlay unless it names one
    expect(lintSupervisor('run-supervisor', root).compiled?.policies.max_per_tick).toBe(3);
  });

  test('knowhow without measurement remains approvable (backwards-compatible) and pre-existing pending proposals approve cleanly', () => {
    const r = rig();
    // 1) new remember without measurement: proposes, hints, and approves into a knowhow card
    const proposal = r.say('기억해: overloaded host -> inspect the queue')!;
    expect(proposal.text).toContain('참고: «재는 명령: <명령>»');
    const approval = r.say('승인', { role: 'op', pane: 'p-op' })!;
    expect(approval.text).toContain('knowhow K-');
    expect(r.mem.knowhow().items).toHaveLength(1);
    expect(r.mem.knowhow().items[0]!.text).toContain('- 재는 명령: (없음)');
    expect(listProposals(r.mem)[0]!.status).toBe('applied');

    // 2) legacy pending proposal JSON on disk (no spec.measure field) approves cleanly
    const legacyPid = 'P-aa11bb';
    mkdirSync(join(r.mem.root, 'proposals'), { recursive: true });
    writeFileSync(join(r.mem.root, 'proposals', `${legacyPid}.json`), JSON.stringify({
      v: 1, pid: legacyPid, at: '2026-11-27T12:00:00.000Z', agent: 'run-supervisor',
      channel: 'ws:supervisors', messageId: 'cm-1-legacy', proposedBy: 'OPERATOR',
      kind: 'remember', title: '기억 (knowhow) · run-supervisor',
      diff: '+ knowhow «legacy rule»\n+   상황: legacy rule\n+   처방: do legacy action',
      diffHash: '112233445566', undo: '손 편집', status: 'pending',
      spec: { store: 'knowhow', title: 'legacy rule', situation: 'legacy rule', prescription: 'do legacy action', text: 'legacy rule -> do legacy action' },
    }));
    const legacyApproval = r.say(`승인 ${legacyPid}`, { role: 'op', pane: 'p-op' })!;
    expect(legacyApproval.text).toContain('knowhow K-');
    expect(r.mem.knowhow().items.some(i => i.text.includes('do legacy action') && i.text.includes('- 재는 명령: (없음)'))).toBe(true);
    expect(listProposals(r.mem).find(p => p.pid === legacyPid)?.status).toBe('applied');
  });

  test('remember with measure requires a rule, and stores - 재는 명령 on approval', () => {
    const r = rig();
    expect(r.say('기억해: measure: ps -ef')!.text).toContain('Please provide a rule as well as a measurement command');
    const card = r.say('기억해: 큐가 밀리면 → 워커 수를 본다\n재는 명령: eln ops status')!;
    expect(card.text).toContain('+   재는 명령: eln ops status');
    expect(r.say('승인', { role: 'op', pane: 'p-op' })!.text).toContain('knowhow K-');
    expect(r.mem.knowhow().items[0]!.text).toContain('- 재는 명령: eln ops status');
  });

  test('remember → knowhow on approval; reject leaves nothing; pack → overlay only, the repo pack untouched', () => {
    const r = rig();
    r.say('기억해: 런처가 아닌 pid → 손대지 말고 기록만 닫는다');
    r.say('거절');
    expect(r.mem.knowhow().items.some(i => i.text.includes('런처가 아닌 pid'))).toBe(false);
    r.say('기억해: 런처가 아닌 pid → 손대지 말고 기록만 닫는다\nmeasure: ps -ef');
    expect(r.say('승인', { role: 'op', pane: 'p-op' })!.text).toContain('knowhow K-');
    expect(r.mem.knowhow().items[0]!.text).toContain('- 재는 명령: ps -ef');
    expect(r.mem.knowhow().items.filter(i => i.text.includes('런처가 아닌 pid'))).toHaveLength(1);
    const pack = readFileSync(r.deps.packPath, 'utf8');
    expect(r.say('팩: providers.grok.nope 1')!.text).toContain('없다');
    const card = r.say('팩: providers.openai-codex.accounts.team.credits false → until_reset')!;
    expect(card.text).toContain('+ providers.openai-codex.accounts.team.credits: until_reset');
    r.say(`승인 ${card.evidence[0]!.slice('proposal:'.length)}`);
    expect(readFileSync(r.deps.overlayPath, 'utf8')).toBe('providers:\n  openai-codex:\n    accounts:\n      team:\n        credits: until_reset\n');
    expect(readFileSync(r.deps.packPath, 'utf8')).toBe(pack);
  });
});

describe('왜 실패했어', () => {
  test('the reason the journal carries · «원인 미기록» for a row without one · the writer now always records a reason', () => {
    const r = rig();
    appendJournal(r.mem.root, [{ v: 1, at: '2026-11-27T12:10:00Z', agent: 'run-supervisor', status: 'failed', action: 'end-zombie-pregate', target: 'pregate:a', what: 'pid 77987 명령줄이 pregate 런처가 아니다', why: '11435분', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'X' },
      { v: 1, at: '2026-11-27T12:11:00Z', agent: 'run-supervisor', status: 'failed', action: 'end-zombie-pregate', target: 'pregate:b', what: 'pid 43850 명령줄이 pregate 런처가 아니다', why: '11713분', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'X' },
      { v: 1, at: '2026-11-27T12:12:00Z', agent: 'run-supervisor', status: 'failed', action: 'relaunch-pregate', target: 'pregate:c', what: '', why: '', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'X' }]);
    const rows = readJournal(r.mem.root, Date.parse('2026-11-27T00:00:00Z'), Date.parse('2026-11-28T00:00:00Z'));
    expect(rows.map(x => x.reason)).toEqual(['pid 77987 명령줄이 pregate 런처가 아니다', 'pid 43850 명령줄이 pregate 런처가 아니다', REASON_MISSING]);
    expect(r.say('@run-supervisor 왜 실패했어?')!.text).toBe('[run-supervisor] 오늘(2026-11-27) run-supervisor 실패 3건 — 원인(일지):\n- ×2 end-zombie-pregate: pid 77987 명령줄이 pregate 런처가 아니다\n- 원인 미기록 1건 — 일지에 원인이 없다. 이제부터 실패·거절 줄마다 reason 을 남긴다.');
  });
});
