import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { livePrTriagePolicy, type TriagePr } from '../pr-aging/index.js';
import { prStewardPolicyPath } from './create-gate.js';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseStewardPolicy, planStewardTick, runStewardTick } from './tick.js';

const NOW = Date.parse('2026-12-19T10:00:00Z');
const H = 3_600_000; // not-policy: unit conversion
const pol = parseStewardPolicy(readFileSync(prStewardPolicyPath(), 'utf8'));
const triage = livePrTriagePolicy()!;
const pr = (o: Partial<TriagePr> & { pr: number; idleH: number }): TriagePr => ({
  head: String(o.pr).padEnd(40, 'c'), base: 'main', draft: false, title: 'w', labels: [], held: false, green: null, olderReceipt: false,
  redSteps: [], landRefusals: [], cell: null, headRef: `fleet/implement-${o.pr}`, ...o, headAt: { at: NOW - o.idleH * H, source: 'commit' },
} as TriagePr);
const act = (prs: TriagePr[], n: number) => planStewardTick(prs, pol, triage, NOW).find(r => r.pr === n)!.act;

describe('PR-STEWARD tick plan', () => {
  test('the live policy parses', () => { expect(pol.enabled).toBe(true); expect(() => parseStewardPolicy('steward: { enabled: true }')).toThrow(); });
  test('an open cell is repaired, never closed for age', () => {
    expect(act([pr({ pr: 1, idleH: 500, redSteps: ['x'], sameHeadRed: true, cell: { id: 'CELL-A1', status: 'todo' } })], 1)).toBe('repair');
    expect(act([pr({ pr: 1, idleH: 500, cell: { id: 'CELL-A1', status: 'todo' } })], 1)).toBe('keep');
  });
  test('done cell or a newer same-cell PR closes · GREEN, hold, unknown board, person keep never close', () => {
    expect(act([pr({ pr: 1, idleH: 80, cell: { id: 'CELL-A1', status: 'done' } })], 1)).toBe('close');
    const two = [pr({ pr: 1, idleH: 80, cell: { id: 'CELL-A1', status: 'todo' } }), pr({ pr: 2, idleH: 1, cell: { id: 'CELL-A1', status: 'todo' } })];
    expect(act(two, 1)).toBe('close'); expect(act(two, 2)).toBe('keep');
    expect(act([pr({ pr: 1, idleH: 80, green: triage.greenStatuses[0]!, cell: { id: 'CELL-A1', status: 'done' } })], 1)).not.toBe('close');
    expect(act([pr({ pr: 1, idleH: 80, reviewMust: 'core must', cell: { id: 'CELL-A1', status: 'done' } })], 1)).not.toBe('close');
    expect(act([pr({ pr: 1, idleH: 80, title: 'w [hold]', cell: { id: 'CELL-A1', status: 'done' } })], 1)).not.toBe('close');
    expect(act([pr({ pr: 1, idleH: 80, held: true, cell: { id: 'CELL-A1', status: 'done' } })], 1)).toBe('keep');
    expect(act([pr({ pr: 1, idleH: 80, cell: undefined })], 1)).toBe('keep');
    expect(act([pr({ pr: 1, idleH: 80, labels: ['elanous:keep'], headRef: 'person/x', cell: { id: 'CELL-A1', status: 'done' } })], 1)).toBe('keep');
    expect(act([pr({ pr: 1, idleH: 80, labels: ['elanous:keep'], cell: { id: 'CELL-A1', status: 'done' } })], 1)).toBe('close'); // the agent's own keep label
  });
  test('done draft readies · a hold marker or review must does not · already acted is kept', () => {
    const g = triage.greenStatuses[0]!;
    expect(act([pr({ pr: 1, idleH: 3, draft: true, green: g })], 1)).toBe('ready');
    expect(act([pr({ pr: 1, idleH: 3, draft: true, green: g, reviewMust: 'core must' })], 1)).toBe('keep');
    expect(planStewardTick([pr({ pr: 1, idleH: 3, draft: true, green: g })], pol, triage, NOW, new Set([1]))[0]!.act).toBe('keep');
  });
  test('only a same-head RED fails a PR — an older head\'s RED carried by patch-id neither mails nor blocks a GREEN draft · a same-head RED with no step named still repairs', () => {
    const g = triage.greenStatuses[0]!;
    expect(act([pr({ pr: 1, idleH: 500, redSteps: ['x'], sameHeadRed: false, cell: { id: 'CELL-A1', status: 'todo' } })], 1)).toBe('keep');
    expect(act([pr({ pr: 1, idleH: 3, draft: true, green: g, redSteps: ['x'], sameHeadRed: false })], 1)).toBe('ready');
    expect(act([pr({ pr: 1, idleH: 500, redSteps: [], sameHeadRed: true, cell: { id: 'CELL-A1', status: 'todo' } })], 1)).toBe('repair');
  });
  test('sent-state written before the mail: unwritable state → no mail, failed row · a second tick with a new PR never re-mails a mailed head', () => {
    const root = mkdtempSync(join(tmpdir(), 'steward-state-'));
    try {
      const red = (n: number) => pr({ pr: n, idleH: 500, redSteps: ['x'], sameHeadRed: true, cell: { id: `CELL-A${n}`, status: 'todo' } });
      const mails: string[] = [];
      const tick = (prs: TriagePr[]) => runStewardTick({ stateRoot: root, prs, policy: pol, triage, now: new Date(NOW),
        effects: { ready: () => ({ ok: true }), close: () => ({ ok: true }), post: (_to, body) => { mails.push(body); } } });
      mkdirSync(join(root, pol.state), { recursive: true }); // a directory where the state file goes → the write fails
      writeFileSync(join(root, pol.state, 'x'), '');
      const r0 = tick([red(7)]);
      expect(mails.length).toBe(0);
      expect(r0.acts.map(a => [a.pr, a.act, a.ok])).toEqual([[7, 'repair', false]]);
      rmSync(join(root, pol.state), { recursive: true, force: true });
      tick([red(7)]);
      tick([red(7), red(8)]);
      expect(mails.length).toBe(2);
      expect(mails[1]).toContain('#8'); expect(mails[1]).not.toContain('#7');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('a sent-state file that exists but is corrupt → no mail (failed rows) · never treated as «nothing sent»', () => {
    const root = mkdtempSync(join(tmpdir(), 'steward-state-'));
    try {
      mkdirSync(join(root, pol.state, '..'), { recursive: true });
      writeFileSync(join(root, pol.state), '{not json');
      const mails: string[] = [];
      const r = runStewardTick({ stateRoot: root, prs: [pr({ pr: 9, idleH: 500, redSteps: ['x'], sameHeadRed: true, cell: { id: 'CELL-A9', status: 'todo' } })], policy: pol, triage, now: new Date(NOW),
        effects: { ready: () => ({ ok: true }), close: () => ({ ok: true }), post: (_to, body) => { mails.push(body); } } });
      expect(mails).toEqual([]);
      expect(r.acts.map(a => [a.pr, a.act, a.ok])).toEqual([[9, 'repair', false]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('every tick writes one `run` row (an empty run included) so the last run is never an older run with acts', () => {
    const root = mkdtempSync(join(tmpdir(), 'steward-run-'));
    try {
      const eff = { ready: () => ({ ok: true }), close: () => ({ ok: true }), post: () => {} };
      runStewardTick({ stateRoot: root, prs: [pr({ pr: 3, idleH: 3, draft: true, green: triage.greenStatuses[0]! })], policy: pol, triage, now: new Date(NOW), effects: eff });
      runStewardTick({ stateRoot: root, prs: [], policy: pol, triage, now: new Date(NOW + H), effects: eff });
      const rows = readFileSync(join(root, pol.ledger), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { at: string; act: string });
      expect(rows.map(r => r.act)).toEqual(['ready', 'run', 'run']);
      expect(rows[2]!.at).toBe(new Date(NOW + H).toISOString());
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('review FAIL without a must is routed for repair and never readied', () => {
  const failed = pr({ pr: 87, idleH: 5, reviewFail: true, cell: { id: 'CELL-FAIL', status: 'todo' } });
  expect(planStewardTick([failed], pol, triage, NOW)[0]!.act).toBe('repair');
  expect(planStewardTick([{ ...failed, draft: true, green: triage.greenStatuses[0]! }], pol, triage, NOW)[0]!.act).not.toBe('ready');
});

test('review FAIL is handed to DSP despite a previous triage incident; new and unknown heads do not become repairs', () => {
  const fail = pr({ pr: 88, idleH: 4, reviewFail: true, cell: { id: 'CELL-FAIL', status: 'todo' } });
  expect(planStewardTick([fail], pol, triage, NOW, new Set([88]))[0]!.act).toBe('repair');
  expect(act([{ ...fail, headAt: { at: NOW - 3 * H, source: 'commit' } }], 88)).toBe('keep');
  expect(act([{ ...fail, headAt: null }], 88)).toBe('keep');
  expect(act([{ ...fail, reviewFail: null }], 88)).toBe('keep');
});
