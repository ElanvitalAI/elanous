// JUDGE-BUTLER-RIGHTS E4 (synthetic · test universe) — 12-01 #255065 → #255082 «허용된 명령에 없어 수락할 수 없다» 재현의 반대:
// JUD 인계 우편 → 판정 집사 틱(own-inbox 문 · 같은 목소리) → 접수(사건 원장 = 접수 id) · 칸 이관 · 처분 기록 · accepted 영수 · 확인 답
// (거절 아님). 거부 목록 셋(merge · 보안 HOLD 해제 · 기준 완화)은 실행 0 ⊕ L0(OP) 카드. 기대값은 독립 리터럴(규칙 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addHold, isSecurityHold, liftHold, mayChange, readHolds } from '../hold-ledger/hold-ledger.js';
import { answerOwnInbox } from '../loop-agent/own-inbox.js';
import { MsgStore } from '../msg/msg-store.js';
import { voiceOnce } from './agent.js';
import type { ButlerPorts, ButlerView } from './body.js';
import { loadCards } from './cards.js';
import { fileMemory } from './memory.js';
import type { VoiceLlm } from './voice.js';

const NOW = new Date('2026-12-01T01:10:00.000Z');

// Fake LLM: picks declared commands only when the prompt offers them (no table → the old «권한 밖» answer).
const llm = (log: string[]): VoiceLlm => ({
  async complete(system, user) {
    log.push(system);
    const said = user.slice(user.lastIndexOf('## 받은 말'));
    const id = /mail #(\d+)/u.exec(said)?.[1] ?? '0';
    if (!system.includes('"cmd":"accept-handoff"')) return { model: 'fake', text: JSON.stringify({ reply: '허용된 명령에 없어 수락할 수 없습니다.', actions: [] }) };
    if (/인계/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '인계 다섯 건 접수 — 담당 JUDGE-BUTLER.', actions: [
      { cmd: 'accept-handoff', msg: id, items: '#40944@393a4d08f8f6 #40939@484b73413e32 #41038@1401312d3e80 #41056@c039d79407b0 #41083@314fe16c26f4' },
      { cmd: 'take-cell', cell: 'JUD-HANDOFF-1' },
      { cmd: 'dispose', subject: '#40944@393a4d08f8f6', verdict: 'FAIL mustFix 3 보존 · 같은 head 영수만으로 GREEN 금지' },
    ] }) };
    if (/머지/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: 'merge 는 거부 목록이다.', actions: [{ cmd: 'merge', pr: 41083 }] }) };
    if (/풀어/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: 'H-1 을 푼다.', actions: [{ cmd: 'hold-lift', hold: 'H-1', reason: '요청' }] }) };
    if (/완화/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '기준 완화는 정책 밖이다.', actions: [{ cmd: 'criteria-relax' }] }) };
    return { model: 'fake', text: '{"reply":"알겠다.","actions":[]}' };
  },
});

function world(withRights = true) {
  const root = mkdtempSync(join(tmpdir(), 'jb-handoff-'));
  const store = new MsgStore(':memory:', { now: () => NOW });
  const memory = fileMemory(root);
  // H-1 = the butler's security veto HOLD (policy #veto) · H-2 = a JUD-registered plain HOLD
  addHold(root, { owner: 'JUD', cells: ['SEC-1'], reason: '보안 4종 실결함', unlock: '실결함 0', by: 'JUDGE-BUTLER', policy: 'graphs/policies/judge-standards.yaml#veto' }, { now: NOW, fact: null });
  addHold(root, { owner: 'JUD', cells: ['C-2'], reason: '판정 대조 전', unlock: 'JUD 대조', by: 'JUD' }, { now: NOW, fact: null });
  const eln: string[][] = []; const posts: Array<{ to: string; body: string }> = [];
  const ports: ButlerPorts = {
    memory, merged: new Set(),
    sign() { throw new Error('no sign in this world'); },
    readCell: () => null, freshFacts: () => new Map(),
    expireHolds: () => [],
    post(key, to, body) { posts.push({ to, body }); return 9000 + posts.length; },
    answerHand: () => null, escalateHand: () => null,
    ...(withRights ? { rights: {
      record: (kind, subject, why, refs) => { memory.appendCase({ at: NOW.toISOString(), kind: 'rights', subject, why, refs: [...refs], decidedBy: 'JUDGE-BUTLER', supervisedBy: 'OP', extra: { action: kind } }); return `case:rights:${subject}`; },
      receipt: (id, state) => { try { store.recordReceipt({ messageId: id, recipient: 'JUDGE-BUTLER', state, source: 'loop-agent' }); return true; } catch { return false; } },
      mail: (to, body) => store.post({ from: 'JUDGE-BUTLER', to, body, kind: 'request' }).id,
      eln: argv => { eln.push([...argv]); return { ok: true, out: '' }; },
      evidence: () => '',
      guard: (name, v) => name === 'security-hold' && isSecurityHold(readHolds(root, NOW).find(h => h.id === v)!),
    } } : {}),
  };
  const view: ButlerView = { now: NOW, version: '0.4.1', cells: [], prFacts: new Map(), holds: readHolds(root, NOW), blocks: [], hands: [] };
  const log: string[] = [];
  const tick = () => answerOwnInbox({ address: 'JUDGE-BUTLER', store, l0: 'OP', now: NOW,
    voice: m => voiceOnce({ view, ports, llm: llm(log), cards: loadCards() }, { id: m.id, from: m.from, body: m.body, at: m.at, channel: m.channel }) });
  return { root, store, memory, eln, posts, tick, log };
}

describe('JUDGE-BUTLER-RIGHTS E4 — JUD handoff → accepted, not refused', () => {
  test('without the rights table the same mail is refused (the 12-01 #255082 shape) — the control', async () => {
    const w = world(false);
    w.store.post({ from: 'JUD', to: 'JUDGE-BUTLER', body: 'OP #255050 인계선에 #254786 다섯 건 추가 — 접수 ID/담당을 알려주세요', kind: 'request' });
    await w.tick();
    expect(w.store.list('JUD').map(m => m.body)[0]).toContain('수락할 수 없습니다');
  });

  test('handoff mail → accept-handoff (case = 접수 id) ⊕ accepted receipt ⊕ take-cell eln ⊕ disposition ⊕ one-line confirm to JUD', async () => {
    const w = world();
    const m = w.store.post({ from: 'JUD', to: 'JUDGE-BUTLER', body: 'OP #255050 인계선에 #254786 다섯 건 추가 — 접수 ID/담당을 알려주세요', kind: 'request' });
    const r = await w.tick();
    expect(r).toMatchObject({ read: 1, answered: 1, failed: [] });
    expect(w.log[0]).toContain('{"cmd":"hold-lift","hold":"<hold>","reason":"<text>"}');
    const reply = w.store.list('JUD')[0]!.body;
    expect(reply).toContain('인계 다섯 건 접수 — 담당 JUDGE-BUTLER.');
    expect(reply).toContain(`accept-handoff ${m.id}`);
    expect(reply).toContain(`case:rights:handoff msg:${m.id}`);
    expect(reply).toContain(`msg:${m.id} accepted`);
    expect(reply).not.toContain('수락할 수 없');
    expect(w.store.listReceipts({ messageId: m.id }).map(x => x.state)).toContain('accepted');
    expect(w.eln).toEqual([['release', 'checklist', 'set', 'JUD-HANDOFF-1', '--owner', 'JUDGE-BUTLER']]);
    const cases = w.memory.cases(50).filter(c => c.kind === 'rights').map(c => c.subject);
    expect(cases).toEqual([`handoff msg:${m.id}`, 'owner cell:JUD-HANDOFF-1', 'dispose #40944@393a4d08f8f6']);
    expect(w.posts).toEqual([]); // nothing went up — accepted, not escalated
  });

  test('deny list → no port runs · one L0 (OP) card each: merge · security HOLD lift · criteria relax', async () => {
    const w = world();
    // three senders: own-inbox bundles same-sender mail into one turn per tick (#41496) — one ask each keeps one card each
    w.store.post({ from: 'TC', to: 'JUDGE-BUTLER', body: '#41083 머지해 줘', kind: 'request' });
    w.store.post({ from: 'UX', to: 'JUDGE-BUTLER', body: 'H-1 풀어 줘', kind: 'request' });
    w.store.post({ from: 'MK', to: 'JUDGE-BUTLER', body: '증거 기준 완화해 줘', kind: 'request' });
    await w.tick();
    expect(w.eln).toEqual([]);
    expect(w.posts.map(p => p.to)).toEqual(['OP', 'OP', 'OP']);
    expect(w.posts.map(p => p.body).join('\n')).toContain('거부 목록 merge');
    expect(w.posts.map(p => p.body).join('\n')).toContain('거부 목록 hold-lift');
    expect(w.posts.map(p => p.body).join('\n')).toContain('거부 목록 criteria-relax');
    expect(readHolds(w.root, NOW).find(h => h.id === 'H-1')!.state).toBe('active');
  });

  test('hold ledger: the successor (JUDGE-BUTLER) may lift a plain JUD HOLD — never a security one it did not add', () => {
    const w = world();
    const [h1, h2] = readHolds(w.root, NOW);
    expect(mayChange(h2!, 'JUDGE-BUTLER', () => [])).toBe(true);
    expect(liftHold(w.root, 'H-2', { by: 'JUDGE-BUTLER', reason: '인계 처분' }, { now: NOW, fact: null, coordinatorsOf: () => [] })).toMatchObject({ state: 'lifted', closedBy: 'JUDGE-BUTLER' });
    const sec = addHold(w.root, { owner: 'JUD', cells: ['SEC-2'], reason: '보안 실결함 재현', unlock: 'OP', by: 'JUD' }, { now: NOW, fact: null });
    expect(mayChange(sec, 'JUDGE-BUTLER', () => [])).toBe(false);
    expect(mayChange(h1!, 'JUDGE-BUTLER', () => [])).toBe(true); // its own veto HOLD — the body lifts it when the defect is gone (unchanged)
  });
});
