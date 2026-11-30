import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setItemIfSnapshot } from '../release-loop/checklist.js';
import { runTick, type ButlerPorts } from './body.js';
import { fileMemory } from './memory.js';
import type { PrFacts } from './done-when.js';

const version = '9.9.9';
const head = 'a'.repeat(40);
// a money PR (judging.yaml same_pr_fix) — the cited «must-fail» leg blocks only on such a PR (JUDGE-REVIEW-ONE-LINE)
const prFacts = new Map<number, PrFacts>([[123, { pr: 123, merged: true, landedHead: head, files: ['src/billing/a.ts'], securityFindings: [], binding: { declared: ['SPLIT-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/123-${head.slice(0, 12)}-minim5`, focusedFiles: 1, focused: { pass: 4, fail: 0 }, focusedExit: 0 } }]]);
afterEach(() => resetElanousConfigDir());

// NO-AUTO-PAPER-CELLS (대표 11-29): on the real checklist ledger a split sign never adds a cell — the edge rides on the sign line,
// a failed sign retries cleanly in a fresh process, and the board keeps exactly the one cell throughout.
test('runTick on the real ledger: the edge is a line on the signed cell (no FU cell) · retry after restart signs once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'split-ledger-'));
  setElanousConfigDir(root);
  addItem(version, { id: 'SPLIT-1', title: 'feature', doneCriterion: 'core works; retry works' });
  setItem(version, 'SPLIT-1', { evidence: '#123' }, 'TC');
  const readCell = (id: string) => listChecklist(version).items.find(i => i.id === id) ?? null;
  let mode: 'must-fail' | 'pass' = 'must-fail';
  let failSign = false;
  const ports: ButlerPorts = {
    memory: fileMemory(join(root, 'butler')), merged: new Set([123]), readCell,
    freshFacts: () => prFacts,
    sign: (id, evidence, expected, attribution) => {
      if (failSign) throw new Error('synthetic sign failure');
      setItemIfSnapshot(version, id, { status: 'green', evidence }, 'JUDGE-BUTLER', expected as Parameters<typeof setItemIfSnapshot>[4], attribution);
    },
    decomposeCriterion: async () => ({ trusted: true, policyVersion: '1', requirements: [
      { id: 'R1', text: 'core works', classification: 'must' }, { id: 'R2', text: 'retry works', classification: 'edge' },
    ] }),
    judgeCriterion: async ({ requirements }) => ({ trusted: true, policyVersion: '1', requirements: requirements.map(r => ({
      id: r.id, classification: r.classification ?? 'must', fulfilled: r.id === 'R1' && mode === 'pass', evidenceIds: r.id === 'R1' ? ['PR-123'] : [], reason: 'fixture',
      // JUDGE-NOT-OVERSTRICT: a must refuses only as a cited contradiction (verbatim clause ⊕ the contradicting evidence id)
      ...(r.id === 'R1' && mode === 'must-fail' ? { gap: 'contradicted' as const, clause: 'core works' } : {}),
    })) }),
    expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null,
  };
  const tick = (tickPorts: ButlerPorts = ports) => runTick({ now: new Date('2026-11-27T08:10:00Z'), version, cells: listChecklist(version).items, prFacts, holds: [], blocks: [], hands: [] }, tickPorts);
  expect((await tick()).signed).toEqual([]);
  expect(listChecklist(version).items.map(i => i.id)).toEqual(['SPLIT-1']);
  mode = 'pass'; failSign = true;
  const failed = await tick();
  expect(failed.signed).toEqual([]);
  expect(failed.signRefused.some(x => x.why.includes('synthetic sign failure'))).toBe(true);
  let items = listChecklist(version).items;
  expect(items.map(i => i.id)).toEqual(['SPLIT-1']);
  expect(items.find(i => i.id === 'SPLIT-1')?.status).toBe('yellow');
  // Continue from the same on-disk ledger and memory in a fresh OS process.
  const base = import.meta.dir;
  const child = spawnSync(process.execPath, ['-e', `
    import { setElanousConfigDir } from ${JSON.stringify(join(base, '../elanous-config-dir.js'))};
    import { listChecklist, setItemIfSnapshot } from ${JSON.stringify(join(base, '../release-loop/checklist.js'))};
    import { runTick } from ${JSON.stringify(join(base, 'body.js'))};
    import { fileMemory } from ${JSON.stringify(join(base, 'memory.js'))};
    import { join } from 'node:path';
    const root = process.env.FIXTURE_ROOT; setElanousConfigDir(root);
    const head = 'a'.repeat(40), version = '9.9.9';
    const pf = new Map([[123, { pr: 123, merged: true, landedHead: head, files: ['src/a.ts'], securityFindings: [], binding: { declared: ['SPLIT-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: 'PREGATE-GREEN/123-aaaaaaaaaaaa-minim5', focusedFiles: 1, focused: {pass: 4, fail: 0}, focusedExit: 0 } }]]);
    const readCell = id => listChecklist(version).items.find(i => i.id === id) ?? null;
    const ports = { memory: fileMemory(join(root, 'butler')), merged: new Set([123]), readCell, freshFacts: () => pf,
      sign: (id, evidence, expected, attribution) => setItemIfSnapshot(version, id, {status:'green', evidence}, 'JUDGE-BUTLER', expected, attribution),
      decomposeCriterion: async () => ({trusted:true, policyVersion:'1', requirements:[{id:'R1',text:'core works',classification:'must'},{id:'R2',text:'retry works',classification:'edge'}]}),
      judgeCriterion: async ({requirements}) => ({trusted:true, policyVersion:'1', requirements:requirements.map(r => ({id:r.id, classification:r.classification, fulfilled:r.id === 'R1', evidenceIds:r.id === 'R1' ? ['PR-123'] : [], reason:'fixture'}))}),
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null };
    const result = await runTick({now:new Date('2026-11-27T08:10:00Z'),version,cells:listChecklist(version).items,prFacts:pf,holds:[],blocks:[],hands:[]}, ports);
    console.log(JSON.stringify(result.signed));
  `], { env: { ...process.env, FIXTURE_ROOT: root }, encoding: 'utf8' });
  expect(child.stderr).toBe('');
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout.trim())).toEqual(['SPLIT-1']);
  items = listChecklist(version).items;
  expect(items.map(i => i.id)).toEqual(['SPLIT-1']);
  const signed = items.find(i => i.id === 'SPLIT-1')!;
  expect(signed).toMatchObject({ status: 'green', updatedBy: 'JUDGE-BUTLER' });
  expect(signed.evidence).toContain('엣지 미확인(칸 없음): retry works');
  expect((signed.evidence ?? '').split('\n').filter(l => l.startsWith('E4 대기 — '))).toHaveLength(1);
  expect((await tick({ ...ports, memory: fileMemory(join(root, 'butler')) })).signed).toEqual([]);
  expect(listChecklist(version).items.map(i => i.id)).toEqual(['SPLIT-1']);
}, 30_000); // a fresh OS process continues the ledger — slow on a loaded host
