import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { compareCopiesAndDeadCode } from '../../../kit/quality/copies-and-dead-code.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-CHECK-COUNTS-MAIN-COPIES-ONCE',
  title: 'Two light checks reuse the main scan',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'quality-repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    };
    git('init', '-qb', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'src/base.ts'), `export const existing = 1; // ${ctx.universeRoot}\n`);
    git('add', '.');
    git('commit', '-qm', 'main');
    const dir = join(effectiveInstanceRoot(), 'cache', 'quality-main');
    writeFileSync(join(repo, 'src/pr.ts'), 'export const newOne = 2;\n');
    const first = compareCopiesAndDeadCode(repo, { baseRef: 'main' });
    const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
    const mainKey = createHash('sha256').update(JSON.stringify([`2-${Bun.version}`, 30, [['src/base.ts', `export const existing = 1; // ${ctx.universeRoot}\n`]]])).digest('hex') + '.json';
    if (!files.includes(mainKey)) return { ok: false, diff: 'expected main scan cache' };
    const cache = join(dir, mainKey);
    const initial = statSync(cache).ino;
    const blobDir = join(effectiveInstanceRoot(), 'cache', 'quality-blobs');
    const blobKey = (text: string) => {
      const bytes = Buffer.from(text);
      const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      return createHash('sha256').update(JSON.stringify([`2-${Bun.version}`, sha, false, 30])).digest('hex') + '.json';
    };
    const baseBlob = join(blobDir, blobKey(`export const existing = 1; // ${ctx.universeRoot}\n`));
    if (!existsSync(baseBlob)) return { ok: false, diff: 'expected cached main blob' };
    const blobInode = statSync(baseBlob).ino;
    writeFileSync(join(repo, 'src/pr.ts'), 'export const another = 3;\n');
    const second = compareCopiesAndDeadCode(repo, { baseRef: 'main' });
    const reused = statSync(cache).ino === initial && statSync(baseBlob).ino === blobInode
      && existsSync(join(blobDir, blobKey('export const newOne = 2;\n')))
      && existsSync(join(blobDir, blobKey('export const another = 3;\n')));
    const counts = first.kind === 'measured' && second.kind === 'measured'
      && first.main.total === 1 && first.head.total === 2 && first.addedUnusedExports[0]?.name === 'newOne'
      && second.main.total === 1 && second.head.total === 2 && second.addedUnusedExports[0]?.name === 'another'
      && first.ok === false && second.ok === false;
    const failures: string[] = [];
    const payload = JSON.stringify({ version: 'other' });
    const wrongVersion = JSON.stringify({ payload, checksum: createHash('sha256').update(payload).digest('hex') });
    for (const bad of ['{', '', wrongVersion]) {
      writeFileSync(cache, bad);
      const result = compareCopiesAndDeadCode(repo, { baseRef: 'main' });
      if (result.kind !== 'measured' || result.head.total !== 2 || readFileSync(cache, 'utf8') === bad) failures.push(bad);
    }

    // Drive the same generated cheap-check program as a real worker in separate checkouts.
    // Only the external isolation gate is faked. All quality, merge, receipt and cache code is real.
    const server = join(ctx.universeRoot, 'server');
    const template = join(ctx.universeRoot, 'template');
    mkdirSync(join(template, 'src/kit/quality'), { recursive: true });
    mkdirSync(join(template, 'src/instance'), { recursive: true });
    mkdirSync(join(template, 'src/storage'), { recursive: true });
    mkdirSync(join(template, 'src/worker'), { recursive: true });
    mkdirSync(join(template, 'scripts'), { recursive: true });
    mkdirSync(join(template, 'graphs/policies'), { recursive: true });
    copyFileSync(resolve(import.meta.dir, '../../../../graphs/policies/elan-workdir.yaml'), join(template, 'graphs/policies/elan-workdir.yaml'));
    for (const path of ['src/kit/quality/copies-and-dead-code.ts', 'src/instance/resolve.ts', 'src/storage/file-lock.ts', 'src/worker/host-layout.ts', 'src/elanous-config-dir.ts']) {
      copyFileSync(resolve(import.meta.dir, '../../../..', path), join(template, path));
    }
    // Observe entries into the real tree scanner, rather than inferring a count from cache files.
    // This probe only appends an event; the scanner and its inputs/results remain unchanged.
    const scanLog = join(ctx.universeRoot, 'main-scans.log');
    const qualityPath = join(template, 'src/kit/quality/copies-and-dead-code.ts');
    const qualitySource = readFileSync(qualityPath, 'utf8');
    const scanEntry = '  const { bySig, count } = detectDuplicates(files, minLines';
    if (!qualitySource.includes(scanEntry)) throw new Error('scanner observation point missing');
    writeFileSync(qualityPath, qualitySource.replace(scanEntry,
      `  if (!files.has('src/pr.ts')) require('node:fs').appendFileSync(${JSON.stringify(scanLog)}, 'main\\n');\n${scanEntry}`));
    const scanCount = () => existsSync(scanLog) ? readFileSync(scanLog, 'utf8').split('\n').filter(Boolean).length : 0;
    writeFileSync(join(template, 'scripts/ci-isolation-hardcode-gate.ts'), "console.log('[isolation-gate] PASS');\n");
    writeFileSync(join(template, 'src/base.ts'), 'export const baselineValue = 1;\n');
    const tg = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: template, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`fixture git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    tg('init', '-qb', 'main'); tg('config', 'user.name', 'Sim'); tg('config', 'user.email', 'sim@example.invalid');
    tg('add', '.'); tg('commit', '-qm', 'main');
    const main = tg('rev-parse', 'HEAD');
    tg('update-ref', 'refs/remotes/origin/main', main);
    writeFileSync(join(template, 'src/pr.ts'), 'export const firstChange = 2;\n');
    tg('add', '.'); tg('commit', '-qm', 'first PR');
    const head1 = tg('rev-parse', 'HEAD');
    tg('checkout', '-q', 'main');
    writeFileSync(join(template, 'src/pr.ts'), 'export const secondChange = 3;\n');
    tg('add', '.'); tg('commit', '-qm', 'second PR');
    const head2 = tg('rev-parse', 'HEAD');
    const makeCheckout = (name: string, head: string) => {
      const checkout = join(ctx.universeRoot, name);
      const clone = spawnSync('git', ['clone', '-q', '--no-hardlinks', template, checkout], { encoding: 'utf8' });
      if (clone.status !== 0) throw new Error(`fixture clone: ${clone.stderr}`);
      const setup = (...args: string[]) => {
        const r = spawnSync('git', args, { cwd: checkout, encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`fixture checkout: ${r.stderr}`);
      };
      setup('update-ref', 'refs/remotes/origin/main', main);
      setup('checkout', '-q', '--detach', head);
      return checkout;
    };
    const startCheck = (checkout: string, head: string) => {
      const child = spawn(process.execPath, ['-e', cheapScript({ head, main }, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 })], {
        cwd: checkout, env: { ...process.env, ELANOUS_STATE_DIR: server, ELANOUS_STATE_DIR_SOURCE: 'test' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });
      return new Promise<{ rc: number | null; stdout: string; stderr: string }>((done, reject) => {
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('light check timed out')); }, 30_000);
        child.on('error', reject);
        child.on('close', rc => { clearTimeout(timer); done({ rc, stdout, stderr }); });
      });
    };
    const runCheck = (name: string, head: string) => startCheck(makeCheckout(name, head), head);
    const answer = (r: { rc: number | null; stdout: string; stderr: string }, name: string) => {
      let row: any;
      try { row = JSON.parse(r.stdout.trim().split('\n').at(-1)!); }
      catch { throw new Error(`light receipt missing: ${r.stderr.slice(-300)}`); }
      const qc = row.copiesAndDeadCode;
      return r.rc === 0 && row.failures.length === 0
        && qc?.kind === 'measured' && qc.ok === false && qc.main.duplicates === 0
        && qc.head.duplicates === 0 && qc.main.unusedExports > 0 && qc.head.unusedExports === qc.main.unusedExports + 1   // main's number grows with the copied files
        && qc.main.total === qc.main.unusedExports && qc.head.total === qc.head.unusedExports && qc.totalIncreased === true
        && qc.addedUnusedExports.some((v: { name: string }) => v.name === name);
    };
    const firstLight = await runCheck('first-light', head1);
    const mainDir = join(server, 'cache', 'quality-main');
    const mainEntries = existsSync(mainDir) ? readdirSync(mainDir).filter(f => f.endsWith('.json')) : [];
    if (mainEntries.length !== 1 || !answer(firstLight, 'firstChange')) return { ok: false, diff: `first full light check failed cache=${mainEntries.length} rc=${firstLight.rc} stdout=${firstLight.stdout.slice(-1800)} stderr=${firstLight.stderr.slice(-300)}` };
    const mainPath = join(mainDir, mainEntries[0]!);
    const mainInode = statSync(mainPath).ino;
    const secondLight = await runCheck('second-light', head2);
    const sequentialScans = scanCount();
    const sequential = answer(secondLight, 'secondChange') && statSync(mainPath).ino === mainInode && sequentialScans === 1;
    const brokenResults: boolean[] = [];
    for (const [index, bad] of ['{', '', wrongVersion].entries()) {
      writeFileSync(mainPath, bad);
      const result = await runCheck(`recovery-${index}`, head1);
      brokenResults.push(answer(result, 'firstChange') && readFileSync(mainPath, 'utf8') !== bad);
    }
    // Cold concurrent workers use distinct merged checkouts and one shared server cache.
    rmSync(mainDir, { recursive: true, force: true });
    rmSync(scanLog, { force: true });
    const concurrent = await Promise.all([
      runCheck('concurrent-one', head1), runCheck('concurrent-two', head2),
    ]);
    const concurrentScans = scanCount();
    const concurrentOk = concurrentScans === 1 && answer(concurrent[0]!, 'firstChange') && answer(concurrent[1]!, 'secondChange')
      && readdirSync(mainDir).filter(f => f.endsWith('.json')).length === 1;
    // A dead lock holder and an incomplete cache model a process cut before its atomic publish.
    rmSync(mainPath, { force: true });
    const interrupted = spawn(process.execPath, ['-e', `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(`${mainPath}.lock`)}, process.pid + '\\n', {flag:'wx'}); fs.writeFileSync(${JSON.stringify(`${mainPath}.partial.tmp`)}, '{'); console.log('locked'); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((done, reject) => {
      const timer = setTimeout(() => { interrupted.kill('SIGKILL'); reject(new Error('cut fixture timeout')); }, 5000);
      interrupted.stdout.once('data', () => { clearTimeout(timer); done(); });
      interrupted.once('error', reject);
    });
    const stopped = new Promise<void>(done => interrupted.once('close', () => done()));
    interrupted.kill('SIGKILL');
    await stopped;
    const recovery = await runCheck('after-cut', head1);
    const recovered = answer(recovery, 'firstChange') && !existsSync(`${mainPath}.lock`) && readFileSync(mainPath, 'utf8') !== '{';
    ctx.recorder.event('quality.light-checks', { sequential, sequentialScans, concurrent: concurrentOk, concurrentScans, recovered, corrupt: brokenResults.every(Boolean) });
    if (!sequential || !concurrentOk || !recovered || !brokenResults.every(Boolean)) return { ok: false, diff: `full light checks: sequential=${sequential} scans=${sequentialScans} concurrent=${concurrentOk} concurrentScans=${concurrentScans} recovered=${recovered} corrupt=${brokenResults}` };
    ctx.recorder.event('quality.main-cache', { reused, counts, rejected: failures.length === 0 });
    return reused && counts && failures.length === 0 ? { ok: true }
      : { ok: false, diff: `main cache: reused=${reused} counts=${counts} broken=${failures.length}` };
  },
}];
