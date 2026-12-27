import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, type SnapshotRun } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { readOpenDraftInventory } from '../../../../scripts/rhythm/daily.js';

const repo = resolve(import.meta.dir, '../../../..');
const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(repo), 'utf8'));
const target = { slug: 'fixture/open-prs' };
const now = Date.parse('2026-12-25T08:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51734-PROOF',
  title: 'The shared open PR reader sees beyond one page and refuses a cut list',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'open-pr-proof-'));
    const row = (n: number) => ({ number: n, headRefOid: n.toString(16).padStart(40, '0'), title: `PR ${n}`, state: 'OPEN', isDraft: n % 2 === 0, files: [{ path: `src/${n}.ts` }] });
    const answer = (count: number, limit: number, fail = false) => {
      const rows = Array.from({ length: count }, (_, i) => row(i + 1));
      const calls: string[][] = [];
      const p = { ...policy, snapshot: { ...policy.snapshot, listLimit: limit } };
      const run = (args: string[]): SnapshotRun => {
        calls.push(args);
        if (args[0] !== 'pr' || args[1] !== 'list' || fail) return { ok: false, exitCode: 1, stdout: '', stderr: 'fixture failure' };
        const requested = Number(args[args.indexOf('--limit') + 1]);
        return { ok: true, exitCode: 0, stdout: JSON.stringify(rows.slice(0, requested)), stderr: '' };
      };
      return { deps: { stateRoot: join(root, `${count}-${limit}-${fail}`), now: () => now, policy: p, run, sleep: () => {} }, calls };
    };
    const large = answer(1001, 3000);
    const first = readOpenPrSnapshot(target, large.deps);
    const second = readOpenPrSnapshot(target, large.deps);
    const empty = answer(0, 3000);
    const none = readOpenPrSnapshot(target, empty.deps);
    const capped = answer(101, 100);
    let capRejected = false;
    try { readOpenPrSnapshot(target, capped.deps); } catch (e) { capRejected = String(e).includes('may be cut'); }
    const broken = answer(0, 3000, true);
    let failureRejected = false;
    try { readOpenPrSnapshot(target, broken.deps); } catch { failureRejected = true; }
    const results = { count: first.prs.length, last: first.prs.at(-1)?.number, drafts: first.prs.filter(p => p.isDraft).length, source: first.source, cached: second.source, calls: large.calls.length, empty: none.prs.length, capRejected, failureRejected };
    // Run the actual Python entry point with only its external gh command faked.
    const bin = join(root, 'bin');
    const { mkdirSync, chmodSync } = await import('node:fs');
    mkdirSync(bin);
    const fake = join(bin, 'gh');
    writeFileSync(fake, `#!/usr/bin/env python3\nimport json, os, sys\nif sys.argv[1:3] == ['pr', 'list']:\n    n = int(os.environ['FAKE_COUNT'])\n    limit = int(sys.argv[sys.argv.index('--limit') + 1])\n    print(json.dumps([{'number': i, 'title': 'fixture', 'isDraft': False, 'headRefName': 'other', 'headRefOid': 'a'*40, 'updatedAt': '2026-01-01'} for i in range(min(n, limit))] + ([{'number': 101, 'title': 'late fixture', 'isDraft': True, 'headRefName': 'self-impl/late', 'headRefOid': 'a'*40, 'updatedAt': '2026-01-01'}] if n == 101 and limit > 100 else [])))\nelse:\n    print('')\n`);
    chmodSync(fake, 0o755);
    const invoke = (count: number) => spawnSync('python3', ['-B', join(repo, 'scripts/triage-open-drafts.py')], { cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_COUNT: String(count) }, encoding: 'utf8', timeout: 30000 });
    const triage = invoke(101);
    const cap = invoke(3000);
    const zero = invoke(0);
    ctx.recorder.event('open-pr-reader.triage', { status: triage.status, cap: cap.status, zero: zero.status });
    if (triage.status !== 0 || !triage.stdout.includes('#101') || cap.status !== 2 || zero.status !== 0 || !zero.stdout.includes('self-impl draft 0')) return simWorldFailure('triage-inventory', JSON.stringify({ status: triage.status, stdout: triage.stdout, cap: cap.status, zero: zero.status }));
    const python = `import importlib.util, json, pathlib, subprocess, sys\nroot, count = sys.argv[1], int(sys.argv[2])\nsys.path.insert(0, str(pathlib.Path(root)/'scripts/ops'))\ndef load(name, path):\n s=importlib.util.spec_from_file_location(name, str(pathlib.Path(root)/path)); m=importlib.util.module_from_spec(s); sys.modules[name]=m; s.loader.exec_module(m); return m\nw=load('watch', 'scripts/ops/a88_watch.py')\ndef watch_run(args, **kwargs):\n limit=int(args[args.index('--limit')+1]); rows=[dict(number=i, headRefOid='a'*40, isDraft=False, state='OPEN', baseRefName='main') for i in range(1,min(count,limit)+1)]; return subprocess.CompletedProcess(args,0,json.dumps(rows),'')\nw.run=watch_run\nwatch=w.prs_probe()\ns=load('sweep', 'scripts/superseded-draft-sweep.py')\ndef sweep_run(args, input_text=None):\n if args[1:3]==('pr','list'):\n  limit=int(args[args.index('--limit')+1]); return s.CommandResult(True,0,json.dumps([dict(number=i,title='draft') for i in range(1,min(count,limit)+1)]),'')\n return s.CommandResult(True,1,'','failure')\nanswer=s.sweep_open_drafts(sweep_run)\nprint(json.dumps({'watchCount':len(watch) if 'error' not in watch else -1,'watchLast': '1001' in watch,'sweepCount':len(answer) if answer is not None else -1,'sweepLast':answer[-1]['number'] if answer else None}))\n`;
    const pyFixture = join(root, 'other-readers.py');
    writeFileSync(pyFixture, python);
    const other = (count: number) => {
      const p = spawnSync('python3', ['-B', pyFixture, repo, String(count)], { cwd: root, encoding: 'utf8' });
      if (p.status !== 0) throw new Error(p.stderr);
      return JSON.parse(p.stdout) as { watchCount: number; watchLast: boolean; sweepCount: number; sweepLast: number | null };
    };
    const many = other(1001), otherCap = other(3000), otherEmpty = other(0);
    if (many.watchCount !== 1001 || !many.watchLast || many.sweepCount !== 1001 || many.sweepLast !== 1001 || otherCap.watchCount !== -1 || otherCap.sweepCount !== -1 || otherEmpty.watchCount !== 0 || otherEmpty.sweepCount !== 0) return simWorldFailure('other-readers', JSON.stringify({ many, otherCap, otherEmpty }));
    // Daily uses its actual CLI invocation; the fake bun executable is its outside device.
    const fakeBun = join(bin, 'bun');
    writeFileSync(fakeBun, `#!/usr/bin/env python3\nimport json, os, sys\nlimit=int(sys.argv[sys.argv.index('--limit')+1]); n=int(os.environ['FAKE_COUNT'])\nprint(json.dumps([{'number':i,'title':'PR '+str(i),'isDraft':i==1001} for i in range(1,min(n,limit)+1)]))\n`);
    chmodSync(fakeBun, 0o755);
    const oldPath = process.env.PATH, oldCount = process.env.FAKE_COUNT;
    try {
      process.env.PATH = `${bin}:${oldPath}`;
      process.env.FAKE_COUNT = '1001';
      const daily = readOpenDraftInventory('fixture/open-prs');
      process.env.FAKE_COUNT = '3000';
      let refused = false;
      try { readOpenDraftInventory('fixture/open-prs'); } catch { refused = true; }
      process.env.FAKE_COUNT = '0';
      const dailyEmpty = readOpenDraftInventory('fixture/open-prs');
      if (daily.length !== 1 || daily[0]?.number !== 1001 || daily[0]?.title !== 'PR 1001' || !refused || dailyEmpty.length !== 0) return simWorldFailure('daily-inventory', JSON.stringify({ daily, refused, dailyEmpty }));
    } finally {
      process.env.PATH = oldPath;
      if (oldCount === undefined) delete process.env.FAKE_COUNT; else process.env.FAKE_COUNT = oldCount;
    }
    ctx.recorder.event('open-pr-reader.other-boundaries', { many, otherCap, otherEmpty });
    ctx.recorder.event('open-pr-reader.boundaries', results);
    if (results.count !== 1001 || results.last !== 1001 || results.drafts !== 500 || results.source !== 'fresh' || results.cached !== 'cache' || results.calls !== 1 || results.empty !== 0 || !capRejected || !failureRejected) return simWorldFailure('open-pr-reader', JSON.stringify(results));
    return { ok: true };
  },
}];
