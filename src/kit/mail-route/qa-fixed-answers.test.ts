// QA-RETRO fixed answers (AUTHOR-RESOLVE PR · qa retro 12-01 05·09): the three shapes the retro proposed for promotion, driven
// through the REAL doors — the ✋ sender entrance (routeAtEntrance) into a real MsgStore, the chief of staff's real tick
// (supervisorTick over graphs/loop-agents/steward-mail/agent.yaml with the shared mail-queue kind and its live doors), and the
// shipped block table (steward-mail.yaml blockAnswer). Only Jev and the upper model are ports. Expectations are literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentPorts } from '../../loop-agent/runtime.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../loop-agent/v3/mail-queue-kind.js';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../msg/msg-store.js';
import { BUILTIN_HAND_ROUTES_FILE, readHandRoutes, routeAtEntrance } from './index.js';
import { blockFacts, decideBlockAnswer, parseBlockAnswerPolicy, type BlockFacts } from './block-answer.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const TABLE = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: ['HAND-13', 'HAND-11'] }, { coordinator: 'OP', seats: ['COS'] }] });
const parentOf = (seat: string): string => ladder.parentOf(seat);
const hand = (seat: string, block: string, reason: string, line: string) => ({ from: seat, to: 'TC', refs: [`block:${block}`, `seat:${seat}`, `reason:${reason}`],
  body: `[✋ NEED HUMAN · ${seat}] ${line} · 원하는 것: 이 막힘을 풀 결정·입력 (답장하면 그대로 재개) · 선택지: 재개/중단/다른 방법` });

/** One universe: a real msg store and the chief of staff's real tick on it (writer-check lookups are empty literals). */
function universe() {
  const root = mkdtempSync(join(tmpdir(), 'qa-fixed-')); dirs.push(root);
  const stateRoot = join(root, 'state'); mkdirSync(stateRoot, { recursive: true }); mkdirSync(join(root, 'msg'), { recursive: true });
  const storePath = join(root, 'msg', 'messages.db');
  const store = new MsgStore(storePath);
  const card = loadCard('steward-mail');
  const live = liveMailQueueDeps({ stateRoot, card }, { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } });
  // Jev reads these lines as a handover / a coordinator's call — neither is a fixed-answer word: the reason rule answers
  const deps: MailQueueDeps = { ...live, jev: async () => ({ word: 'handover-wait', p: 0.9 }), stewardTick: async () => 'sorting tick (port)', recommend: async () => null };
  const body = createMailQueueBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor), post: () => 1, beat: () => {} };
  return { store, tick: async () => (await supervisorTick(card, body, ports, new Date())).report, close: () => store.close() };
}

describe('✋ DEPENDENCY_WAIT / OWNER_UNKNOWN → the chief of staff answers (not TC by hand)', () => {
  test('a DEPENDENCY_WAIT ✋ addressed to TC lands at COS and is closed by ONE resolve with the resume answer', async () => {
    const u = universe();
    try {
      // the live shape of msg:254734 (HAND-13 → TC · «기존 PR 단일 작성선 결정 필요»)
      const env = hand('HAND-13', 'blk-254734', 'DEPENDENCY_WAIT', '기존 PR 단일 작성선 결정이 필요하며 독립 검토에서 재현한 세 결함의 수정·검증이 남음.');
      await routeAtEntrance(env, { classifyHand: async () => 'wip-handoff', cells: null, table: TABLE, parentOf, isLive: () => true });
      expect(env.to).toBe('COS');
      const q = u.store.post({ ...env, kind: 'request', intent: 'decision', needsAck: true, correlationId: 'blk-254734' }, { dedupe: false });
      await u.tick();
      const outs = u.store.listReplies(q.id).filter(m => (m.refs ?? []).includes('hand-outcome:resolve'));
      expect(outs.length).toBe(1);
      expect(outs[0]!.from).toBe('COS');
      expect(outs[0]!.body).toContain('dependency-wait');
      expect(outs[0]!.body).toContain('재개 — 기다리지 않는다');
      expect(outs[0]!.body).toContain('eln work who <칸>');
      expect(outs[0]!.body).toContain('eln msg post --to TC --kind question');
      // TC gets no ✋ to answer — at most the rule's ONE bundled «확인 요청» from COS (steward-mail-queue notify · per owner per hour)
      const tc = u.store.list('TC', 0, 50);
      expect(tc.filter(m => (m.refs ?? []).some(r => r.startsWith('reason:'))).length).toBe(0);
      expect(tc.map(m => m.from)).toEqual(['COS']);
      // a second tick answers nothing new
      await u.tick();
      expect(u.store.listReplies(q.id).filter(m => (m.refs ?? []).includes('hand-outcome:resolve')).length).toBe(1);
    } finally { u.close(); }
  });
  test('a resource outage under DEPENDENCY_WAIT still goes to GUARDIAN (the classifier overrides the fixed answer for env)', async () => {
    const env = hand('HAND-11', 'blk-res', 'DEPENDENCY_WAIT', '원격 호스트 ssh 응답 없음 — pregate 를 돌릴 호스트가 내려가 있다.');
    await routeAtEntrance(env, { classifyHand: async () => 'env', cells: null, table: TABLE, parentOf, isLive: () => true });
    expect(env.to).toBe('GUARDIAN');
  });
  test('an OWNER_UNKNOWN ✋ lands at COS (the writer-check door answers it)', async () => {
    const env = hand('HAND-11', 'blk-251124', 'OWNER_UNKNOWN', '0.4.7 HAND-11 소유 칸 0건 — DSP·TC 의 단일 writer 정렬 필요.');
    await routeAtEntrance(env, { classifyHand: async () => null, cells: null, table: TABLE, parentOf, isLive: () => true });
    expect(env.to).toBe('COS');
  });
});

describe('block table G — a receipt park on the hand\'s own open PR is released for every awaited seat', () => {
  const doc = parse(readFileSync(join(import.meta.dir, 'steward-mail.yaml'), 'utf8')) as { blockAnswer: unknown };
  const problems: string[] = [];
  const p = parseBlockAnswerPolicy(doc.blockAnswer, problems);
  const facts = (o: Partial<BlockFacts>): BlockFacts => ({ kind: 'receipt', about: 'receipt', otherWip: false, ownPr: true, otherWriter: 'none', cellPr: true, runner: 'none', ...o });
  // the live shape: HAND-CC-3 → TRAIN-MANAGER «PR #41177 head 1018e68b21f2 minim5 light PREGATE-GREEN — 착지 대기»
  const block = { version: '0.4.2', cell: 'DISPATCH-REGISTRY-ONE', by: 'HAND-CC-3', on: 'TRAIN-MANAGER', at: '2026-12-01T00:00:00.000Z', kind: 'receipt', about: 'receipt' };
  test('the shipped table parses · G is open', () => {
    expect(problems).toEqual([]);
    expect([...p.openPatterns].sort()).toEqual(['E', 'F', 'G', 'H']);
  });
  test('receipt ⊕ own open PR → G release with the «hand part done» answer · on TRAIN-MANAGER · JUD · TC alike', () => {
    for (const on of ['TRAIN-MANAGER', 'JUD', 'TC']) {
      const d = decideBlockAnswer({ ...block, on }, facts({}), p);
      expect([on, d.verdict, d.verdict === 'answer' ? `${d.pattern}-${d.action}` : '']).toEqual([on, 'answer', 'G-release']);
      expect(d.verdict === 'answer' && d.text.startsWith('영수 대기는 질문이 아니다')).toBe(true);
    }
  });
  test('no own PR → not G (the hand still owes the receipt) · a question block is not G', () => {
    expect(decideBlockAnswer(block, facts({ ownPr: false }), p)).toEqual({ verdict: 'wait', why: 'not-for-steward' });
    expect(decideBlockAnswer({ ...block, kind: 'question' }, facts({ kind: 'question', about: 'other' }), p)).toEqual({ verdict: 'wait', why: 'not-for-steward' });
  });
});


test('QA ledger: exact pregate status only, owned PR and cell required', () => {
  const problems: string[] = [];
  const policy = parseBlockAnswerPolicy(parse(readFileSync(join(import.meta.dir, 'steward-mail.yaml'), 'utf8')).blockAnswer, problems);
  expect(problems).toEqual([]);
  const block = { version: '0.4.2', cell: 'OP-SIGNAL-OWNER-BATCH', by: 'HAND-AGY-3', on: 'PREGATE', at: '2026-12-01T02:34:01.689Z', kind: 'question', about: 'other', reason: 'PR #41271 test-worker pregate 실행 중' };
  const pr = { number: 41271, title: 'OP-SIGNAL-OWNER-BATCH', branch: 'hand-agy-3/x', updatedAt: block.at, author: block.by };
  const facts = (b = block, prs = [pr]) => blockFacts({ block: b, cells: [], prs, nowMs: Date.parse(block.at), pull: { doorPrHoldMin: 240, writerLeaseMin: 60 } as any, pregateHosts: ['test-worker'] });
  expect(blockFacts({ block, cells: [], prs: [pr], nowMs: Date.parse(block.at), pull: { doorPrHoldMin: 240, writerLeaseMin: 60 } as any }).pregatePark).toBe(false);
  expect(facts({ ...block, reason: 'PR #41271 other-worker pregate 실행 중' }).pregatePark).toBe(false);
  expect(decideBlockAnswer(block, facts(), policy)).toMatchObject({ verdict: 'answer', pattern: 'H', action: 'release' });
  for (const b of [{...block, reason: block.reason + ' 보안 승인?'}, {...block, reason: 'PR #41272 test-worker pregate 실행 중'}, {...block, on: 'OP'}, {...block, about: 'security'}]) {
    expect(facts(b).pregatePark).toBe(false);
  }
  expect(facts(block, [{...pr, author: 'OTHER'}]).pregatePark).toBe(false);
  expect(facts(block, [{...pr, title: 'OTHER-CELL'}]).pregatePark).toBe(false);
});
