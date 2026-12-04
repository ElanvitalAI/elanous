// DESKTOP-HITL-CARD — an Elan ask becomes one decision (stamped on the organ line), the Work board keys its Needs you card
// by that decision id, an answer anywhere closes it and the Elan resumes. Expectations are literals (rule 11).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { createArtifactsLedger } from './artifacts-ledger.js';
import { askStamper, decisionSurfaces, decisionTier, parseHitlPolicy, syncAskAnswers, HITL_POLICY_PATH } from './hitl.js';
import { createOrganEventStore } from './organ-event-store.js';
import { workBoard } from './work-board.js';
import { workCanvasPolicy } from './work-policy.js';

const POLICY = workCanvasPolicy();
const NOW = new Date('2026-12-03T20:40:00.000Z');
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hitl-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

function world(raiseFails = false) {
  const decisions = new DecisionLedger({ stateDir: join(dir, 'state'), now: () => NOW, resolveVersion: () => ({ released: '0.4.5', dev: '0.4.6', codename: null }), pointToBus: () => undefined });
  const ledger = raiseFails ? { raiseOnce: () => { throw new Error('ledger locked'); } } : decisions;
  const artifacts = createArtifactsLedger(join(dir, 'artifacts'), POLICY);
  const store = createOrganEventStore({ dir: join(dir, 'organs'), policy: POLICY, ledger: artifacts, now: () => NOW, stampAsk: askStamper({ ledger: ledger as DecisionLedger, now: () => NOW }) });
  return { decisions, store };
}

const RUN = [
  { type: 'organ.formed', gen: 4, title: 'Event prep organ', depts: { design: { label: 'Design', color: '#b4387a', elan: 'elan-design' } },
    nodes: [{ id: 'booth-image', label: 'Booth image', dept: 'design', deps: [], tool: 'make' }] },
  { type: 'node.started', gen: 4, node: 'booth-image', dept: 'design' },
  { type: 'human.needed', gen: 4, node: 'booth-image', dept: 'design', elan: 'elan-design', ask: 'Which wall gets the logo? Left or right.', options: ['Left wall', 'Right wall'] },
];

test('HITL-POLICY — the shipped file parses; a default choice outside the options is refused', () => {
  const text = readFileSync(HITL_POLICY_PATH, 'utf8');
  const p = parseHitlPolicy(text);
  expect(p.tiers.delegated).toEqual({ badge: true, os: false, push: false, telegram: false });
  expect(p.tiers.first_class).toEqual({ badge: true, os: true, push: true, telegram: true });
  expect(() => parseHitlPolicy(text.replace('default_choice: a', 'default_choice: z'))).toThrow('ask.default_choice must be one of the default option keys');
});

test('HITL-TIER — crown categories are first class; a tier ref decides; an untagged decision keeps today\'s loudness', () => {
  expect(decisionTier({ category: 'money', refs: ['tier:delegated'] })).toBe('first_class');
  expect(decisionTier({ category: 'other', refs: ['tier:delegated'] })).toBe('delegated');
  expect(decisionTier({ category: 'scope', refs: [] })).toBe('first_class');
  expect(decisionSurfaces({ category: 'other', refs: ['tier:auto'] })).toEqual({ badge: false, os: false, push: false, telegram: false });
});

test('HITL-STAMP — an Elan ask becomes one ledger decision and the Needs you card carries its id', () => {
  const { decisions, store } = world();
  expect(store.append('kd-event-prep', RUN)).toEqual({ appended: 3, lastSeq: 3 });
  const asked = store.all('kd-event-prep')!.find((e) => e.type === 'human.needed')!;
  expect(asked.decisionId).toBe('D-20261203-01');
  expect(asked.options).toEqual([{ key: 'a', label: 'Left wall' }, { key: 'b', label: 'Right wall' }]);
  expect([asked.default, asked.dueAt, asked.tier]).toEqual(['a', '2026-12-03T21:10:00.000Z', 'delegated']);
  const entry = decisions.show('D-20261203-01');
  expect([entry.status, entry.title, entry.raisedBy.agent]).toEqual(['open', 'Which wall gets the logo? Left or right.', 'elan:elan-design']);
  expect(entry.refs).toEqual(['organ-ask:kd-event-prep:4:booth-image:3:1796330400000', 'tier:delegated', 'organ:kd-event-prep', 'node:booth-image']);
  const board = workBoard(store.all('kd-event-prep')!, POLICY, NOW);
  const needs = board.columns.find((c) => c.label === 'Needs you')!;
  expect(needs.cards.map((c) => [c.id, c.node, c.status])).toEqual([['D-20261203-01', 'booth-image', 'needs-you']]);
  expect(needs.cards[0]!.decision).toEqual({ id: 'D-20261203-01', options: [{ key: 'a', label: 'Left wall' }, { key: 'b', label: 'Right wall' }], default: 'a', dueAt: '2026-12-03T21:10:00.000Z', tier: 'delegated' });
});

test('HITL-SYNC — an answer on another surface closes the card once and the Elan resumes', () => {
  const { decisions, store } = world();
  store.append('kd-event-prep', RUN);
  expect(syncAskAnswers({ store, ledger: decisions })).toEqual({ replied: 0 });
  decisions.decide('D-20261203-01', 'b', { kind: 'human', via: 'telegram', platformUserId: '42' });
  expect(syncAskAnswers({ store, ledger: decisions })).toEqual({ replied: 1 });
  expect(syncAskAnswers({ store, ledger: decisions })).toEqual({ replied: 0 });
  const last = store.all('kd-event-prep')!.at(-1)!;
  expect([last.type, last.node, last.decisionId, last.choice, last.who, last.text, last.seq]).toEqual(['human.replied', 'booth-image', 'D-20261203-01', 'b', 'you (telegram)', 'Right wall', 4]);
  const board = workBoard(store.all('kd-event-prep')!, POLICY, NOW);
  expect(board.columns.map((c) => [c.id, c.cards.map((x) => x.id)])).toEqual([['todo', []], ['doing', ['booth-image']], ['review', []], ['needs', []], ['done', []]]);
});

test('HITL-RAISE-FAILS — the ask is still written (keyed by its unit) when the ledger refuses', () => {
  const { store } = world(true);
  store.append('kd-event-prep', RUN);
  const asked = store.all('kd-event-prep')!.find((e) => e.type === 'human.needed')!;
  expect(asked.decisionId).toBeUndefined();
  const board = workBoard(store.all('kd-event-prep')!, POLICY, NOW);
  expect(board.columns.find((c) => c.id === 'needs')!.cards.map((c) => [c.id, c.decision])).toEqual([['booth-image', null]]);
});

test('HITL-AUTO — an auto-tier ask raises nothing', () => {
  const { decisions, store } = world();
  store.append('kd-event-prep', [...RUN.slice(0, 2), { ...RUN[2], tier: 'auto' }]);
  expect(decisions.list({ status: 'all' })).toEqual([]);
});
