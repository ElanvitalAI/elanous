// The live desk port belongs to liveContext; run it in a child with its own HOME and state root.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function measure(root: string): Promise<string | null> {
  const [{ liveContext }, { wakeButler }, { fileMemory }, { liveDeskStore }] = await Promise.all([
    import('../../../judge-butler/live.js'), import('../../../judge-butler/agent.js'),
    import('../../../judge-butler/memory.js'), import('../../../kit/gate-desk/live.js'),
  ]);
  const now = new Date('2026-12-23T02:00:00Z');
  const head = 'a'.repeat(40);
  mkdirSync(join(root, 'review-results'), { recursive: true });
  for (const pr of [1, 2]) writeFileSync(join(root, 'review-results', `second-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({
    pr, headCommit: head, reviewer: 'second', reviewed: true, at: now.toISOString(), verdict: 'fail', mustFix: ['broken'], reviewRounds: { owner: 'OP' },
  }));
  const live = await liveContext(now);
  try {
    if (!live.ports.desk) return 'The live desk port is missing: expected a desk port, observed none.';
    const cell = { id: 'RECEIPT-ONE', title: 'Receipt', status: 'yellow', evidence: 'pr:1' };
    const facts = new Map([[1, { pr: 1, merged: true, landedHead: head, ledgerHead: head, receipt: null, files: [], securityFindings: [], binding: { declared: [cell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } }]]);
    const openCell = { id: 'RECEIPT-TWO', title: 'Open receipt', status: 'yellow', evidence: 'pr:2' };
    facts.set(2, { ...facts.get(1)!, pr: 2, merged: false, binding: { declared: [openCell.id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });
    const view = { now, version: '0.4.25', cells: [cell, openCell], prFacts: facts, holds: [], blocks: [], hands: [] };
    const ports = { memory: fileMemory(root), desk: live.ports.desk, merged: new Set([1]), sign: () => { throw new Error('unexpected sign'); }, readCell: () => cell, freshFacts: () => facts, post: () => null, answerHand: () => null, escalateHand: () => null, expireHolds: () => [] };
    const first = await wakeButler({ view, ports });
    const store = liveDeskStore(root);
    const jobs = store.list().filter(j => j.kind === 'pregate-light');
    const job = jobs.find(j => j.params.pr === '1');
    const openJobs = jobs.filter(j => j.params.pr === '2');
    if (openJobs.length !== 0) return `The tick queued an unlanded PR: expected 0 jobs for PR 2, observed ${openJobs.length}.`; 
    if (job?.status !== 'queued') return `The landed PR receipt was not queued: expected queued, observed ${job?.status ?? 'no job'}. ${JSON.stringify(first.tick)}`;
    if (job.params.head !== head || job.params.merged !== 'true' || job.by !== 'JUDGE-BUTLER') return `The tick did not submit the landed PR through the live desk: expected PR 1 head ${head} merged true by JUDGE-BUTLER, observed ${JSON.stringify(job)}.`;
    if (!first.tick.desk) return 'The real tick did not report its desk: expected a desk report, observed none.';
    await wakeButler({ view, ports: { ...ports, memory: fileMemory(join(root, 'repeat')) } });
    const repeated = store.list().filter(j => j.kind === 'pregate-light' && j.params.pr === '1');
    if (repeated.length !== 1 || repeated[0]?.status !== 'queued') return `The repeated landed PR was not reused: expected one queued job, observed ${JSON.stringify(repeated)}.`;
    const refused = `review-must-open: PR #2 head ${head} review FAIL must 1`;
    const reviewCases: ReadonlyArray<Readonly<Record<string, string>>> = [{}, { merged: 'false' }];
    for (const more of reviewCases) {
      let observed = 'accepted';
      try { live.ports.desk.submit('pregate-light', { pr: '2', head, ...more }); } catch (e) { observed = (e as Error).message; }
      if (observed !== refused) return `The open PR review was not refused: expected ${refused}, observed ${observed} for merged ${JSON.stringify(more)}.`;
    }
    return null;
  } finally { live.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-RECEIPT-FROM-THE-TICK',
  title: 'A tick queues the landed receipt despite an open review',
  async run(ctx) {
    // Type-check the real scene and its imports with the repository's strict compiler options.
    const repo = resolve(import.meta.dir, '../../../..');
    const file = 'src/ux-sim/sim-world/judge/LANDED-RECEIPT-FROM-THE-TICK.ts';
    const typecheck = spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', file], { cwd: repo, encoding: 'utf8', timeout: 120000 });
    const diagnostics = `${typecheck.stdout ?? ''}${typecheck.stderr ?? ''}`;
    ctx.recorder.event('judge:landed-receipt-types', { status: typecheck.status, diagnostics });
    if (typecheck.error || (typecheck.status !== 0 && (typecheck.status !== 1 || !diagnostics.includes('error TS')))) return simWorldFailure(`Type checker failed: ${String(typecheck.error ?? diagnostics)}`);
    const targetDiagnostic = diagnostics.split('\n').find(line => line.startsWith(`${file}(`));
    if (targetDiagnostic) return simWorldFailure(`Type error in landed receipt scene: ${targetDiagnostic}`);
    const home = join(ctx.universeRoot, 'home');
    const root = join(home, '.elanous');
    mkdirSync(root, { recursive: true });
    const script = `import { measure } from ${JSON.stringify(import.meta.url)}; try { const failure = await measure(process.env.ELANOUS_STATE_DIR); console.log(JSON.stringify({ failure })); } catch (e) { console.log(JSON.stringify({ failure: 'The tick could not complete: expected a queued receipt, observed ' + String(e) + '.' })); }`;
    const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, encoding: 'utf8', timeout: 60000 });
    let failure: string | null;
    try { failure = JSON.parse(child.stdout.trim().split('\n').at(-1)!).failure; }
    catch { failure = `The test-universe tick did not start: expected a result, observed exit ${child.status} ${child.stderr.trim()}.`; }
    ctx.recorder.event('judge:landed-receipt-from-tick', { failure });
    return failure ? simWorldFailure(failure) : { ok: true };
  },
}];
