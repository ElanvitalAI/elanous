import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { prMetaDir, readMetaPr, writeMetaPr } from '../../../kit/pr-facts/meta-batch.js';
import { dueLandedText, type LocalFactsDeps } from '../../../kit/pr-facts/local-batch.js';
import { planTick, runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { judgeCell } from '../../../judge-butler/done-when.js';
import { emptyState, fileMemory } from '../../../judge-butler/memory.js';
import type { CollectorDeps, PrMeta } from '../../../judge-butler/collector.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { evidencePrRefs } from '../../../release-loop/green-triage.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-MISSING-PR-READS-ONE-FILE',
  title: 'A missing PR reads only its file and the legacy file',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'missing-pr');
    mkdirSync(root, { recursive: true });
    const file = join(root, 'pr-meta.json');
    for (let n = 1; n <= 40; n++) writeMetaPr(file, n, { head: `head-${n}`, files: [] } as PrMeta);
    writeFileSync(file, JSON.stringify({ 900: { head: 'legacy-900', files: [] } }));
    const files: string[] = [];
    const read = (name: string) => { files.push(name); return readFileSync(name, 'utf8'); };
    const missing = readMetaPr(file, 407841, read);
    ctx.recorder.event('missing-pr.reads', { missing: missing ?? null, files: files.map(name => basename(name)) });
    if (missing !== undefined || JSON.stringify(files) !== JSON.stringify([join(prMetaDir(file), '407841.json'), file]))
      return { ok: false, diff: `missing PR read unexpected files: ${JSON.stringify(files)}` };
    const legacy = readMetaPr(file, 900, read);
    if (legacy?.head !== 'legacy-900') return { ok: false, diff: 'legacy-only row was not found' };

    // This is the real judge refresh path. Unlike its merged-PR collection, it examines every yellow cell's evidence.
    const cell = { id: 'SYNTHETIC-NON-PR', status: 'yellow' as const, evidence: 'JUD #407841: a message, not a pull request' };
    const sources: CollectorDeps = { cells: [cell], merged: new Map(), landedHead: () => null, prMeta: () => null,
      receipt: () => null, security: () => [], contractReview: () => ({ reviewCoreClear: false, securityClear: false }) };
    const refs = evidencePrRefs(cell.evidence);
    if (JSON.stringify(refs) !== '[407841]') return { ok: false, diff: `the evidence did not reach the PR reader: ${JSON.stringify(refs)}` };
    const refresh = dueLandedText({ metaFile: file } as LocalFactsDeps, sources);
    if (JSON.stringify(refresh) !== '[]') return { ok: false, diff: `non-PR was scheduled as a landed PR: ${JSON.stringify(refresh)}` };
    const verdict = judgeCell(cell, new Map());
    ctx.recorder.event('missing-pr.judged', { refresh, verdict });
    if (verdict.kind !== 'missing') return { ok: false, diff: `non-PR cell was not refused: ${JSON.stringify(verdict)}` };

    const now = new Date('2026-12-26T00:00:00.000Z');
    const ports: ButlerPorts = { memory: fileMemory(join(root, 'state')), merged: new Set(), clockMs: () => now.getTime(),
      sign: () => { throw new Error('non-PR must not be signed'); }, readCell: () => cell, runEvidence: () => ({ rc: 1, out: '' }),
      freshFacts: () => new Map(), expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
    const view: ButlerView = { now, version: '0.4.33', cells: [cell], prFacts: new Map(), holds: [], blocks: [], hands: [] };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const planned = await withPolicies(policies, async () => planTick(view, emptyState()));
    const decision = planned.verdicts.get('SYNTHETIC-NON-PR');
    if (readdirSync(prMetaDir(file)).length !== 40 || decision?.kind !== 'missing' || JSON.stringify(decision.missing) !== '["merged PR"]')
      return { ok: false, diff: `judge did not judge the non-PR cell with forty kept rows: ${JSON.stringify(decision)}` };
    const result = await withPolicies(policies, () => runTick(view, ports));
    ctx.recorder.event('missing-pr.tick', { decision, signed: result.signed, notSigned: result.notSigned });
    if (result.signed.length !== 0) return { ok: false, diff: `judge signed the non-PR cell: ${JSON.stringify(result.signed)}` };
    return { ok: true };
  },
}];
