// LOOP-TAB-TALK — a person speaks in a loop agent's els tab (src/loop-agent/v3/loop-tab-talk.ts · loop-view-cli.ts talk port).
// Expectations are independent literals (rule 11) · LLM 0 · the agent's answer comes from the REAL own-inbox door with a fixed voice.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { busPost, readBus } from '../../op-context-bus/bus.js';
import { answerOwnInbox } from '../own-inbox.js';
import { withTabWake } from './agent-trigger.js';
import { loadLoopViewPolicy } from './loop-view.js';
import { loopViewSession, type LoopTalkPort } from './loop-view-cli.js';
import { keysFromStatus, sayToLoopAgent, tabSpeakerVerdict, threadRows, type SpeakerProbe } from './loop-tab-talk.js';

const CARDS = resolve(import.meta.dir, '../../../graphs/loop-agents');
const root = mkdtempSync(join(tmpdir(), 'loop-tab-talk-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const universe = () => { const dir = join(root, `u${++n}`); return { dir, store: new MsgStore(join(dir, 'msg', 'messages.db')) }; };
const T = Date.parse('2026-12-01T01:00:00Z');

test('speaker proof: only the owner attach key (fresh, newest) or the person\'s own terminal speaks', () => {
  const pane = (keys: SpeakerProbe['keys'], now = T): SpeakerProbe => ({ pane: 'p7', keys, ownerTerminal: false, now });
  expect(tabSpeakerVerdict(pane({ personKeyAt: T - 40, machineInputAt: null }))).toEqual({ ok: true, speaker: 'CROWN', via: 'owner-attach' });
  expect(tabSpeakerVerdict(pane({ personKeyAt: T - 40, machineInputAt: T - 900 }))).toEqual({ ok: true, speaker: 'CROWN', via: 'owner-attach' });
  const machine = tabSpeakerVerdict(pane({ personKeyAt: T - 900, machineInputAt: T - 40 }));
  expect(machine.ok ? '' : machine.line).toStartWith('✕ 보내지 않음 — 마지막 입력이 기계 입력이다 · ');
  const never = tabSpeakerVerdict(pane({ personKeyAt: null, machineInputAt: T - 40 }));
  expect(never.ok ? '' : never.line).toStartWith('✕ 보내지 않음 — 이 탭에 사람 키 입력이 없다(기계 입력) · ');
  const stale = tabSpeakerVerdict(pane({ personKeyAt: T - 6_000, machineInputAt: null }));
  expect(stale.ok ? '' : stale.line).toStartWith('✕ 보내지 않음 — 방금 친 Enter 가 사람 키로 확인되지 않았다');
  const silent = tabSpeakerVerdict(pane(null));
  expect(silent.ok ? '' : silent.line).toStartWith('✕ 보내지 않음 — els 서버가 누가 쳤는지 답하지 않았다');
  expect(tabSpeakerVerdict({ pane: null, keys: null, ownerTerminal: true, now: T })).toEqual({ ok: true, speaker: 'CROWN', via: 'owner-terminal' });
  const script = tabSpeakerVerdict({ pane: null, keys: null, ownerTerminal: false, now: T });
  expect(script.ok ? '' : script.line).toStartWith('✕ 보내지 않음 — 이 화면은 사람 터미널이 아니다(파이프·스크립트)');
  expect(keysFromStatus('{"state":"idle","personKeyAt":1764550800000}')).toEqual({ personKeyAt: 1764550800000, machineInputAt: null });
  expect(keysFromStatus('not json')).toBe(null);
});

test('wake: a state-changed wake gains the agent\'s wake.signal once · other wakes stay as written', () => {
  const t = { condition: { predicate: { kind: 'state-changed', parts: [{ file: '{stateRoot}/res/reaper/registry.jsonl' }] }, cooldown_min: 1, max_wait_min: 1 } };
  const once = withTabWake(t, 'guardian');
  expect(once).toEqual({ condition: { predicate: { kind: 'state-changed', parts: [{ file: '{stateRoot}/res/reaper/registry.jsonl' }, { file: '{stateRoot}/loop-agents/guardian/wake.signal' }] }, cooldown_min: 1, max_wait_min: 1 } });
  expect(withTabWake(once, 'guardian')).toEqual(once);
  expect(withTabWake({ cron: '*/5 * * * *' }, 'guardian')).toEqual({ cron: '*/5 * * * *' });
});

/** The talk port over a temp universe: the real doors, a scripted key proof. */
function port(dir: string, store: MsgStore, keys: () => SpeakerProbe['keys']): LoopTalkPort {
  return {
    thread: () => threadRows(store, ['GUARDIAN'], 8),
    now: () => T,
    speak: async (text, at) => {
      const v = tabSpeakerVerdict({ pane: 'p7', keys: keys(), ownerTerminal: false, now: at });
      if (!v.ok) return { ok: false, line: v.line };
      const r = sayToLoopAgent({ store, stateRoot: dir, agentId: 'guardian', address: 'GUARDIAN', speaker: v.speaker, text, now: new Date(T),
        bus: (input) => { const p = busPost(dir, input, { now: T }); return p.kind === 'posted' ? p.entry.id : p.id; } });
      return { ok: r.ok, line: r.line };
    },
  };
}

test('E4: GUARDIAN tab line → mail ⊕ bus ⊕ wake → a synthetic tick answers → the answer shows in the same tab', async () => {
  const { dir, store } = universe();
  try {
    const s = loopViewSession({ target: 'GUARDIAN', cardsRoot: CARDS, stateRoot: dir, policy: loadLoopViewPolicy(), mail: null, now: () => new Date(T),
      talk: port(dir, store, () => ({ personKeyAt: T - 30, machineInputAt: null })) });
    s.refresh();
    for (const k of ['수호자', ', ', '호스트 부하 어때?']) expect(s.key(k)).toBe(false);
    expect(s.talk()!.draft).toBe('수호자, 호스트 부하 어때?');
    expect(s.key('\r')).toBe(false);
    await s.settled();
    // ① the mail door: one request from CROWN to GUARDIAN
    const sent = store.list('GUARDIAN', 0, 10);
    expect(sent.map(m => [m.from, m.to, m.kind, m.body])).toEqual([['CROWN', 'GUARDIAN', 'request', '수호자, 호스트 부하 어때?']]);
    expect(s.talk()!.draft).toBe('');
    expect(s.talk()!.note).toMatch(new RegExp(`^→ #${sent[0]!.id} GUARDIAN 에 보냄 · 지금 깨움 신호 · 예상 답 ~\\d\\d:\\d\\d \\(`));
    // ② the bus: the raw words as a ceo-request on the OP space
    expect(readBus(dir, 'OP').map(i => [i.type, i.from, i.source, i.body, i.refs.join(' ')]))
      .toEqual([['ceo-request', 'CEO', 'els-loop-tab', '수호자, 호스트 부하 어때?', `msg:${sent[0]!.id} loop:GUARDIAN`]]);
    // ③ the wake signal the registry watches
    const signal = join(dir, 'loop-agents', 'guardian', 'wake.signal');
    expect(JSON.parse(readFileSync(signal, 'utf8'))).toEqual({ at: '2026-12-01T01:00:00.000Z', msg: sent[0]!.id, by: 'CROWN' });
    // ④ a synthetic tick: the real own-inbox door with a fixed voice
    const rep = await answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now: new Date(),
      voice: async () => ({ reply: 'load/ncpu 0.4 — 정상', refs: [], folded: false }) });
    expect(rep.answered).toBe(1);
    // ⑤ the same tab draws the thread: the person's line, then the agent's answer
    s.refresh();
    const lines = s.frame(120, 40);
    expect(lines.some(l => l.endsWith('\u{1F451} › 수호자, 호스트 부하 어때?'))).toBe(true);
    expect(lines.some(l => l.endsWith(`GUARDIAN → \u{1F451}: load/ncpu 0.4 — 정상 · 근거 msg:${sent[0]!.id}`))).toBe(true);
    expect(lines.at(-1)).toBe('Enter 보내기 · Esc 지우기(빈 줄이면 나가기) · Ctrl-R 새로 읽기 · 답은 위 «대화»에 붙는다');
    expect(lines.at(-2)).toBe('› ▏');
  } finally { store.close(); }
});

test('a line the server did not see typed by the person is refused: nothing posted, the line stays, one repair line', async () => {
  const { dir, store } = universe();
  try {
    const s = loopViewSession({ target: 'guardian', cardsRoot: CARDS, stateRoot: dir, policy: loadLoopViewPolicy(), mail: null, now: () => new Date(T),
      talk: port(dir, store, () => ({ personKeyAt: T - 60_000, machineInputAt: T - 20 })) });
    s.refresh();
    s.key('가디언 꺼\r');
    await s.settled();
    expect(store.list('GUARDIAN', 0, 10)).toEqual([]);
    expect(readBus(dir, 'OP')).toEqual([]);
    expect(existsSync(join(dir, 'loop-agents', 'guardian', 'wake.signal'))).toBe(false);
    expect(s.talk()!.draft).toBe('가디언 꺼');
    expect(s.talk()!.note).toBe('✕ 보내지 않음 — 마지막 입력이 기계 입력이다 · 사람 터미널(els attach)에서 직접 친 줄만 보낸다 — 다른 자리·프로그램은 우편으로: eln msg post --from <내 자리> --to <주소> --kind request \'<말>\'');
    // Esc clears a typed line · Esc on an empty line leaves the tab · Ctrl-C always leaves
    expect(s.key('\u001b')).toBe(false);
    expect(s.talk()!.draft).toBe('');
    expect(s.key('\u001b')).toBe(true);
    expect(s.key('\u0003')).toBe(true);
  } finally { store.close(); }
});

test('the read-only view (no talk port) keeps its keys and footer', () => {
  const { dir, store } = universe();
  try {
    const s = loopViewSession({ target: 'guardian', cardsRoot: CARDS, stateRoot: dir, policy: loadLoopViewPolicy(), mail: null, now: () => new Date(T) });
    s.refresh();
    expect(s.frame(100, 30).at(-1)).toBe('q 나가기 · r 새로 읽기 · 파일 변화(틱·우편 초인종)마다 갱신');
    expect(s.key('q')).toBe(true);
    expect(s.talk()).toBe(null);
  } finally { store.close(); }
});
