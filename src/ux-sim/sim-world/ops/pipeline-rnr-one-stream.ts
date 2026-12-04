// PIPELINE-RNR-ONE-STREAM — literal evidence against the real pipeline fold, lint and judge.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePipelineContract, foldPipelineBoard, decideStageCapacity, type BoardSources } from '../../../kit/pipeline/index.js';
import { pipelineLintFindings } from '../../../kit/pipeline/live.js';
import { parseLiaisonMap } from '../../../kit/liaison/index.js';
import { judgeCell, type PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PIPELINE-RNR-ONE-STREAM',
  title: 'Pipeline stage ownership, capacity handoff, and judge receipt',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'pipeline-fixture');
    mkdirSync(dir, { recursive: true });
    const contractText = readFileSync(join(repo, 'graphs/contracts/pipeline.yaml'), 'utf8');
    const parsed = parsePipelineContract(contractText);
    if (!parsed.contract) return { ok: false, reason: 'contract parse failed', diff: parsed.errors.join('; ') };
    const c = parsed.contract;
    const now = Date.parse('2026-12-02T08:00:00.000Z');
    const at = (m: number) => new Date(now + m * 60000).toISOString();
    const rows = [-35, -25, -15, -5].map(m => ({ type: 'capacity', at: at(m), actor: 'REVIEW-LOOP', fields: { queue: 30, running: 8, executed: 8, failed: 0 } }));
    rows.push({ type: 'capacity', at: at(-1), actor: 'GATE-DESK', fields: { queue: 0, running: 0, executed: 1, failed: 0 } });
    const fixture = { rows, slots: { at: at(0), stages: { review: { cap: 8 }, test: { cap: 4 }, land: { cap: 16 } } } };
    writeFileSync(join(dir, 'devices.json'), JSON.stringify(fixture));
    const devices = JSON.parse(readFileSync(join(dir, 'devices.json'), 'utf8')) as typeof fixture;
    const src: BoardSources = { now, phase: 'NORMAL', ...devices, knob: (actor, name) => actor === 'REVIEW-LOOP' && name === 'scale_max_parallel' ? { value: 8, desiredId: null, desiredAt: null } : null };
    const board = foldPipelineBoard(c, src);
    const decisions = decideStageCapacity(c, board, src, { baseOf: () => 8, signedCapOf: () => 16, lastDecidedAt: () => null });
    const review = decisions.find(d => d.stage === 'review');
    const updated = foldPipelineBoard(c, { ...src, slots: { at: at(0), stages: { review: { cap: 15 } } }, knob: (actor, name) => actor === 'REVIEW-LOOP' && name === 'scale_max_parallel' ? { value: 15, desiredId: 'cos-1', desiredAt: at(-2) } : null });
    const liaisonText = readFileSync(join(repo, 'graphs/policies/liaison-map.yaml'), 'utf8');
    const mutated = parseLiaisonMap(liaisonText.replace('measure: reviewWaitingOverSlots, want: { at_most: 0 }', 'measure: null, want: null'));
    const lint = mutated.map ? pipelineLintFindings(mutated.map, repo) : [];
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const cell = { id: 'C-1', status: 'yellow', evidence: '#40494' };
    const facts = (receiptHead: string) => new Map([[40494, { pr: 40494, merged: true, landedHead: head, files: ['src/x.ts', 'src/x.test.ts'], securityFindings: [], binding: { declared: ['C-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head: receiptHead, dir: 'PREGATE-GREEN/40494-aaaaaaaaaaaa-host', focusedFiles: 1, focused: { pass: 1, fail: 0 } } } satisfies PrFacts]]);
    const signed = judgeCell(cell, facts(head));
    const stale = judgeCell(cell, facts('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'));
    const checks: [string, boolean, unknown][] = [
      ['shared board missing PR stage, KPI and capacity knob', JSON.stringify(board.stages.map(s => s.id)) === '["pr","pregate","review","judge","land"]' && board.stages.every(s => { const stage = c.stages.get(s.id); return !!stage?.kpi.measure && !!stage.knob; }), board.stages.map(s => ({ id: s.id, owner: s.a, kpi: c.stages.get(s.id)?.kpi, knob: c.stages.get(s.id)?.knob }))],
      ['COS desired to GUARDIAN observed to gate-desk execution', review?.route === 'auto' && 'to' in review && review.to === 15 && updated.stages.find(s => s.id === 'review')?.supply?.cap === 15 && updated.stages.find(s => s.id === 'review')?.desired?.value === 15 && updated.stages.find(s => s.id === 'pregate')?.demand?.executed === 1, { review, stages: updated.stages }],
      ['exception handoff', c.stages.get('review')?.exceptions.first === 'REVIEW-LOOP' && c.stages.get('review')?.exceptions.capacity === 'COS' && c.stages.get('review')?.exceptions.resource === 'GUARDIAN' && c.stages.get('review')?.exceptions.first_class === 'OP', c.stages.get('review')?.exceptions],
      ['required null measure rejected', lint.some(f => f.code === 'pipeline-kpi-measure-null' && f.level === 'error'), lint],
      ['judge accepts same-head receipt and rejects stale receipt', signed.kind === 'sign' && stale.kind !== 'sign', { signed, stale }],
    ];
    for (const [name, ok, observed] of checks) ctx.recorder.event('pipeline.check', { name, ok, observed });
    const failed = checks.find(([, ok]) => !ok);
    return failed ? { ok: false, reason: failed[0], diff: `${failed[0]}: ${JSON.stringify(failed[2])}` } : { ok: true };
  },
}];
