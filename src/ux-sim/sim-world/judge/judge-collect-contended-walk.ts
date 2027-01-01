import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { loadPrFactsCachePolicy, signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { contractReviewEvidence } from '../../../kit/requirement-judge/contract-review.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { createLedgerSshGrep, readFocused } from '../../../land-graph/receipt-evidence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-COLLECT-CONTENDED-WALK', title: 'Judge collection keeps immutable history and never waits mid-walk',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('commit', '--allow-empty', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    const file = 'repair.test.ts'; writeFileSync(join(repo, file), "test('keeps rows', () => {});\n");
    git('add', file); git('commit', '-qm', 'fix missing rows'); const head = git('rev-parse', 'HEAD');
    const pr = 71, model = resourceFacts().review.primary;
    const review = (text: string, fixed: boolean) => recordReviewResult(liveReviewIo(root)!, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: model, model, reviewed: true, verdict: 'warn', findings: [{ class: 'core', ...(fixed ? { fixed: true as const } : {}), text }] }).ok;
    if (!review('missing rows', true)) return simWorldFailure('could not record review');
    const raw = `${file}:\n(pass) keeps rows\n 1 pass\n 0 fail\n`; writeFileSync(join(root, 'focused.raw'), raw);
    const receipt = { pr, head, base, dir: root, rawDir: root, host: 'fixture', focused: [file], focusedExit: 0, focusedSha: createHash('sha256').update(raw).digest('hex') };
    const trace = join(root, 'git-trace'); const oldTrace = process.env.GIT_TRACE; process.env.GIT_TRACE = trace;
    try {
      const first = contractReviewEvidence(root, pr, head, receipt, repo);
      const lines = () => existsSync(trace) ? readFileSync(trace, 'utf8').split('\n').filter(s => s.includes(' log ') && s.includes('--no-merges')).length : 0;
      const calls = lines();
      const second = contractReviewEvidence(root, pr, head, receipt, repo);
      if (calls !== 1 || lines() !== 1 || !first.reviewCoreClear || !second.reviewCoreClear) return simWorldFailure(`C2: review or git calls ${calls}/${lines()}`);
      if (!review('new blocking issue', false) || contractReviewEvidence(root, pr, head, receipt, repo).reviewCoreClear) return simWorldFailure('E2: new review did not block');
      // A missing repository makes git fail. Creating it afterwards must allow a retry.
      const broken = join(root, 'unavailable');
      if (!review('missing rows', true)) return simWorldFailure('cannot restore review');
      if (contractReviewEvidence(root, pr, head, receipt, broken).reviewCoreClear) return simWorldFailure('E1: failed history cleared review');
      const { symlinkSync } = await import('node:fs'); symlinkSync(repo, broken, 'dir');
      if (!contractReviewEvidence(root, pr, head, receipt, broken).reviewCoreClear) return simWorldFailure('E1: failed history was not retried');
    } finally { if (oldTrace === undefined) delete process.env.GIT_TRACE; else process.env.GIT_TRACE = oldTrace; }
    let asks = 0; const remote = createLedgerSshGrep(() => { asks++; return { status: 255, stdout: '' }; }, () => null);
    for (let n = 0; n < 10; n++) {
      const dir = join(root, `receipt-${n}`); mkdirSync(dir);
      if (readFocused({ ...receipt, dir, rawDir: `/gone/${n}`, host: 'gone' }, remote) !== 'unreadable') return simWorldFailure(`C3: receipt ${n} not unreadable`);
    }
    if (asks !== 1) return simWorldFailure(`C3: server asked ${asks} times`);
    const cacheFile = join(root, 'cache.json'), marker = join(root, 'walk-complete'), holderResult = join(root, 'holder-result');
    const count = loadPrFactsCachePolicy().sweepSliceRows * 12, prs = Array.from({ length: count }, (_, i) => i + 1);
    const open = () => signingCache(root, () => null, () => {}, { file: cacheFile, epoch: () => 'rules', inactiveRefreshTicks: 100, ruling: () => '' });
    const seed = open(); seed.beginPass();
    for (const n of prs) seed.begin(n)({ pr: n, merged: true, landedHead: head, ledgerHead: head, files: ['x.ts'], receipt: null, securityFindings: [], reviewCoreClear: true, securityClear: true, binding: null } as PrFacts, true);
    seed.flush(true);
    const header = JSON.parse(readFileSync(cacheFile, 'utf8')); header.pass += 1000; writeFileSync(cacheFile, JSON.stringify(header));
    const lock = `${cacheFile}.save.lock`;
    const child = spawn(process.execPath, ['-e', `const fs=require('fs');const [lock,marker,result]=process.argv.slice(1);fs.writeFileSync(lock,process.pid+'\\n');console.log('ready');let start=Date.now();let t=setInterval(()=>{if(fs.existsSync(marker)||Date.now()-start>1000){fs.writeFileSync(result,fs.existsSync(marker)?'walked':'timed out');fs.unlinkSync(lock);clearInterval(t)}},10)`, lock, marker, holderResult], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => { child.stdout!.once('data', () => resolve()); child.once('error', reject); });
    let checked = 0;
    const sources: CollectorDeps = { merged: new Map(prs.map(n => [n, head])), landedHead: () => head, prMeta: () => null, receipt: () => null,
      security: () => { checked++; if (checked === count) writeFileSync(marker, 'complete'); return []; }, contractReview: () => ({ reviewCoreClear: true, securityClear: true }) };
    const cache = open();
    const rows = fleetFacts({ cache, sources, store: fileDeskStore(join(root, 'desk')), kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: 'test', pending: () => {} })(prs, true, 'cache-only');
    if (readFileSync(holderResult, 'utf8') !== 'walked' || checked !== count || rows.size !== count) return simWorldFailure(`C1: walk blocked or lost rows (${checked}/${rows.size})`);
    const saved = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (Object.keys(saved.checks ?? {}).length !== count) return simWorldFailure(`C1: saved ${Object.keys(saved.checks ?? {}).length}/${count} checks`);
    return { ok: true };
  },
}];
