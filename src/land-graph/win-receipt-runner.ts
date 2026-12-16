// A tick owns a separate lock and journal. Only winStore.write changes the boarding decision.
import { writePs1File } from '../platform/win-ps1-write.js';
import { Glob, Transpiler } from 'bun';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { acquireLock, landHome, readLedger, type PrInfo } from './land-graph.js';
import { winPolicy, type winStore } from './win-real-machine.js';

type Limits = Record<'timeout_sec' | 'max_attempts' | 'backoff_sec' | 'tests_per_pr_max', number>;
type Policy = Limits & {
  limits: Limits; host_role: string; host_tag: string; remote_root: string; shared_modules: string; main_root: string; bun_exe: string;
  archive_exclude: string[]; scene_worlds: string[]; git_buffer_bytes: number; handoff: { ko: string; en: string };
};
export function runnerPolicy() {
  // winPolicy caches the whole YAML document, including this runner section.
  const policy = winPolicy() as ReturnType<typeof winPolicy> & { runner: Policy };
  const p = { ...policy.runner };
  for (const k of ['timeout_sec', 'max_attempts', 'backoff_sec', 'tests_per_pr_max'] as const) {
    if (!Number.isSafeInteger(p[k]) || !Number.isSafeInteger(p.limits[k]) || p.limits[k] < 1) throw Error('runner policy');
    p[k] = Math.min(p.limits[k], Math.max(1, p[k]));
  }
  if (![p.remote_root, p.shared_modules, p.main_root, p.bun_exe].every(s => /^[A-Za-z]:(?:\/[\w-]+)+(?:\.exe)?$/.test(s)) ||
      !p.archive_exclude.length || !p.scene_worlds.length || !p.host_role || !p.host_tag) throw Error('runner policy');
  return p;
}

type Scene = { ref: string; module: string };
type Plan = { tests: string[]; scenes: Scene[] };
type Git = (...args: string[]) => string;
function plan(git: Git, pr: PrInfo, p: Policy): Plan | { reason: string } {
  const w = winPolicy();
  const matches = (patterns: string[], path: string) => patterns.some(s => new Glob(s).match(path));
  const changed = pr.files.filter(f => matches(w.windows_paths, f) && !matches(w.exclude, f));
  const files = new Set(git('ls-tree', '-rz', '--name-only', pr.head).split('\0'));
  const safe = (s: string) => /^[\w./-]+$/.test(s) && !s.includes('..');
  const tests = new Set<string>();
  const uncovered = new Set(changed);
  const modules = new Map<string, string>();
  for (const file of changed) {
    const pair = file.replace(/\.[^./]+$/, '.test.ts');
    if (pair !== file && safe(pair) && files.has(pair)) {
      tests.add(pair);
      uncovered.delete(file);
    }
    modules.set(file.replace(/\.tsx?$/, ''), file);
  }
  const scenes = new Map<string, Scene>();
  const scanner = new Transpiler({ loader: 'ts' });
  for (const world of p.scene_worlds) {
    const dir = 'src/ux-sim/sim-world/' + world + '/';
    const packs = 'src/ux-sim/worlds/packs/' + world + '/';
    const imports = new Map<string, string[]>();
    // Read the selected commit, including its scene registrations, never the HQ checkout.
    const needles = [...new Set([...modules.keys()].map(m => posix.basename(m)))];
    if (!needles.length) continue;
    const hits = git('grep', '-l', '-F', ...needles.flatMap(n => ['-e', n]), pr.head, '--', dir);
    for (const hit of hits.split('\n').filter(Boolean)) {
      const file = hit.slice(pr.head.length + 1);
      if (!safe(file) || !file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
      const covered = scanner.scanImports(git('show', hit))
        .filter(i => i.path.startsWith('.'))
        .map(i => modules.get(posix.join(posix.dirname(file), i.path).replace(/\.[jt]sx?$/, '')))
        .filter((f): f is string => !!f);
      if (covered.length) imports.set(file, covered);
    }
    if (!imports.size) continue;
    const shards = git('grep', '-l', '-F', ...[...imports.keys()].flatMap(m => ['-e', m]), pr.head, '--', packs);
    for (const shard of shards.split('\n').filter(Boolean)) {
      if (!shard.endsWith('.yaml')) continue;
      for (const s of parse(git('show', shard)).scenarios ?? []) {
        const covered = imports.get(s.module);
        if (!covered || typeof s.id !== 'string' || !/^[\w-]+$/.test(s.id)) continue;
        const ref = world + '/' + s.id;
        if (scenes.has(ref)) throw Error('duplicate scene');
        scenes.set(ref, { ref, module: s.module });
        for (const f of covered) uncovered.delete(f);
      }
    }
  }
  if (uncovered.size) return { reason: 'uncovered:' + uncovered.size };
  const total = tests.size + scenes.size;
  if (total > p.tests_per_pr_max) return { reason: 'over-cap:' + total };
  return { tests: [...tests], scenes: [...scenes.values()] };
}

export function parseEvidence(raw: string, tests: boolean, scenes: number) {
  try {
    const { pass, fail, green, red } = JSON.parse(raw);
    if (![pass, fail, green, red].every(n => Number.isSafeInteger(n) && n >= 0) ||
        green + red !== scenes || (pass + fail > 0) !== tests || (!tests && !scenes)) return null;
    const result = fail || red ? 'fail' as const : 'pass' as const;
    return { result, summary: `${pass} pass · ${fail} fail · 장면 ${green + red} ${red ? 'RED' : 'GREEN'}` };
  } catch { return null; }
}

// The kernel resolves modules relative to its own checkout. A short-lived re-export
// keeps the kernel and judge on main while relative scene imports stay on the PR.
const sceneLauncher = `
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
const [source, ref, file, output] = process.argv.slice(2);
const main = process.cwd();
const { runSimKit } = await import(pathToFileURL(join(main, 'src/ux-sim/simkit/run.ts')).href);
const [world, id] = ref.split('/');
const module = 'src/ux-sim/sim-world/receipt-' + randomUUID() + '.ts';
const packRoot = output + '.pack';
mkdirSync(packRoot);
writeFileSync(join(packRoot, 'sim-world-' + world + '.yaml'), JSON.stringify({schema:1, world, scenarios:[{id,module}]}));
writeFileSync(join(packRoot, 'sim-world-expect.json'), JSON.stringify({schema:1, entries:{
  [ref]: {expect:'green', greenSince:'win-receipt', reason:'Windows receipt requires a measured pass'}
}}));
const bridge = join(main, module);
writeFileSync(bridge, 'export * from ' + JSON.stringify(pathToFileURL(join(source, file)).href), {flag:'wx'});
try {
  const { receipt } = await runSimKit({ref, packRoot, parent: packRoot, sourceHead: null});
  writeFileSync(output, JSON.stringify(receipt), {flag:'wx'});
} finally { unlinkSync(bridge); }
`;

function removeTree(dir: string) {
  return `if (Test-Path -LiteralPath '${dir}') {
    if ([IO.Directory]::Exists('${dir}/node_modules')) { [IO.Directory]::Delete('${dir}/node_modules') }
    Remove-Item -LiteralPath '${dir}' -Recurse -Force
  }`;
}

// Only a compact structured result crosses SSH. Neither test logs nor paths enter the journal.
function script(dir: string, reports: string, p: Policy, work: Plan, sha: string, refresh: boolean) {
  const array = (xs: string[]) => '@(' + xs.map(x => "'" + x + "'").join(',') + ')';
  const main = p.main_root + '/runner';
  return String.raw`
$bun = '${p.bun_exe}'
$source = '${dir}/source'
New-Item -Type Directory -Path $source | Out-Null
foreach ($key in @('HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP','ELANOUS_STATE_DIR')) {
  $path = '${dir}/' + $key
  New-Item -Type Directory -Path $path | Out-Null
  Set-Item -Path "Env:$key" -Value $path
}
$env:NO_COLOR = '1'
${refresh ? `${removeTree(main)}
New-Item -Type Directory -Path '${main}' | Out-Null
tar.exe -xf '${dir}/main.tar' -C '${main}'
if ($LASTEXITCODE -ne 0) { exit 1 }
New-Item -ItemType Junction -Path '${main}/node_modules' -Target '${p.shared_modules}' | Out-Null
Set-Content -LiteralPath '${main}/.runner-sha' -Value '${sha}'` : ''}
Set-Location -LiteralPath $source
tar.exe -xf '${dir}/source.tar'
if ($LASTEXITCODE -ne 0) { exit 1 }
New-Item -ItemType Junction -Path node_modules -Target '${p.shared_modules}' | Out-Null
$tests = ${array(work.tests.map(t => './' + t))}
$r = @{pass=0;fail=0;green=0;red=0}
if ($tests.Count) {
  New-Item -Type Directory -Path '${reports}' | Out-Null
  $xml = '${reports}/junit.xml'
  & $bun test --reporter=junit "--reporter-outfile=$xml" @tests *> $null
  $rc = $LASTEXITCODE
  if (!(Test-Path -LiteralPath $xml -PathType Leaf)) { exit 1 }
  $hash = (Get-FileHash -LiteralPath $xml -Algorithm SHA256).Hash
  $bytes = [IO.File]::ReadAllBytes($xml)
  $stream = [IO.MemoryStream]::new($bytes)
  try {
    if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $hash) { exit 1 }
  } finally { $stream.Dispose() }
  [xml]$report = [Text.Encoding]::UTF8.GetString($bytes)
  $r.byFile = @{}
  $cases = 0
  foreach ($suite in $report.SelectNodes('/testsuites/testsuite[@file]')) {
    $path = [IO.Path]::GetFullPath($suite.GetAttribute('file'), $source)
    $file = [IO.Path]::GetRelativePath($source, $path).Replace('\', '/')
    $count = $suite.SelectNodes('.//testcase[not(skipped)]').Count
    $r.byFile[$file] += $count
    $cases += $count
  }
  # Report missing coverage before any scene can fail or time out.
  foreach ($test in $tests) {
    if (!$r.byFile[$test.Substring(2)]) { $r | ConvertTo-Json -Compress; return }
  }
  $r.fail = $report.SelectNodes('//failure | //error').Count
  if ($r.fail -gt $cases -or ($rc -ne 0 -and !$r.fail)) { exit 1 }
  $r.pass = $cases - $r.fail
}
Set-Location -LiteralPath '${main}'
${work.scenes.map(({ ref, module }, i) => `
$output = '${dir}/scene-${i}.json'
& $bun '${dir}/scene.mjs' $source '${ref}' '${module}' $output *> $null
if ($LASTEXITCODE -ne 0) { exit 1 }
$receipt = Get-Content -LiteralPath $output -Raw | ConvertFrom-Json
if ($receipt.ref -ne '${ref}' -or !$receipt.totals.runs) { exit 1 }
if ($receipt.verdict -eq 'green') { $r.green++ }
elseif ($receipt.verdict -eq 'red') { $r.red++ }
else { exit 1 }`).join('\n')}
$r | ConvertTo-Json -Compress`;
}

type Host = Pick<HostFact, 'host' | 'health' | 'tags' | 'roles' | 'hq' | 'paid' | 'paidApproved' | 'registryHealth'>;
type Remote = (cmd: 'ssh' | 'scp', args: string[], timeout: number) => { status: number | null; stdout: string; error?: NodeJS.ErrnoException };
type Input = {
  root: string; repo: string; store: ReturnType<typeof winStore>; open: () => PrInfo[];
  pr?: number; hosts?: () => readonly Host[]; remote?: Remote; now?: () => number;
};
type Row = { at: string; pr: number; head: string; reason: string; attempt: number; summary?: string; handoff?: string };
export const runnerJournal = (root: string) => join(landHome(root), 'win-receipt-runner.jsonl');

export function pendingWindows(root: string, pr?: number) {
  const pending = new Map<number, { head: string; since: string }>();
  for (const r of readLedger(root)) {
    if (r.synthetic || !Number.isSafeInteger(r.pr) || r.pr <= 0 || r.mode !== 'live' || (pr !== undefined && pr !== r.pr)) continue;
    if (r.event === 'landed' || r.event === 'decision') {
      if (r.event === 'decision' && r.why === 'win-real-machine-missing' && SHA40.test(r.head)) {
        if (pending.get(r.pr)?.head !== r.head) pending.set(r.pr, { head: r.head, since: r.at });
      } else pending.delete(r.pr);
    }
  }
  return pending;
}

export function runOnce(o: Input) {
  const now = o.now ?? Date.now;
  const unlock = acquireLock(o.root, now(), undefined, 'win-receipt.lock');
  if (!unlock) return { reason: 'locked' };
  try {
    const p = runnerPolicy();
    const journal = runnerJournal(o.root);
    const previous = new Map<string, Row>();
    if (existsSync(journal)) for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
      const row: Row = JSON.parse(line);
      previous.set(row.pr + '/' + row.head, row);
    }
    const pending = pendingWindows(o.root, o.pr);
    if (!winPolicy().enabled || !pending.size) return { reason: 'idle' };
    const open = new Map(o.open().map(pr => [pr.number, pr]));
    for (const [n, item] of [...pending].sort((a, b) => Date.parse(a[1].since) - Date.parse(b[1].since))) {
      const pr = open.get(n);
      if (!pr || pr.head !== item.head || pr.state !== 'OPEN' || pr.draft || pr.crossRepo || o.store.decide(pr) !== 'missing') continue;
      const last = previous.get(n + '/' + item.head);
      if (last && (last.handoff || last.reason === 'pass' || last.reason === 'fail' ||
        now() - Date.parse(last.at) < p.backoff_sec * 1000)) continue;
      const attempt = (last?.attempt ?? 0) + 1;
      const outcome = execute(o, pr, p);
      const row: Row = { at: new Date(now()).toISOString(), pr: n, head: pr.head, attempt, ...outcome };
      if (!row.summary && attempt >= p.max_attempts) row.handoff = p.handoff.ko;
      // ps1-encoding: not-ps1 runner journal JSON lines
      appendFileSync(journal, JSON.stringify(row) + '\n', { mode: 0o600 });
      return row;
    }
    return { reason: 'idle' };
  } finally { unlock(); }
}

function execute(o: Input, pr: PrInfo, p: Policy): { reason: string; summary?: string; cleanup?: string; handoff?: string } {
  let reason = 'no-host';
  let local: string | undefined;
  let cleanup: (() => void) | undefined;
  const outcome: { reason: string; summary?: string; cleanup?: string; handoff?: string } = { reason };
  const timeout = p.timeout_sec * 1000;
  const deadline = Date.now() + timeout;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) { reason = 'timeout'; throw Error(reason); }
    return ms;
  };
  try {
    reason = 'source';
    const git: Git = (...args) => {
      const r = spawnSync('git', args, { cwd: o.repo, encoding: 'utf8', timeout: remaining(), maxBuffer: p.git_buffer_bytes });
      if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') reason = 'timeout';
      if (r.error || (r.status !== 0 && !(args[0] === 'grep' && r.status === 1))) throw Error(reason);
      return r.stdout;
    };
    const work = plan(git, pr, p);
    if ('reason' in work) return { ...work, handoff: p.handoff.ko };
    if (!work.tests.length && !work.scenes.length) return { reason: 'no-tests' };
    const hosts = o.hosts?.() ?? resourceFacts({ fresh: true }).hosts;
    const host = hosts.find(h => !h.hq && (!h.paid || h.paidApproved) && h.health === 'healthy' &&
      (!h.registryHealth || h.registryHealth === 'ready') && h.tags?.includes(p.host_tag) &&
      (h.tags.includes('role:' + p.host_role) || h.roles.some(r => r === p.host_role)) &&
      /^[a-zA-Z0-9][\w.-]*$/.test(h.host))?.host;
    if (!host) return outcome;
    const remote: Remote = o.remote ?? ((cmd, args, timeout) => spawnSync(cmd, args, { encoding: 'utf8', timeout }));
    function call(cmd: 'ssh' | 'scp', args: string[], ms = remaining()) {
      reason = cmd;
      const r = remote(cmd, ['-o', 'BatchMode=yes', ...args], ms);
      if (r.error?.code === 'ETIMEDOUT') reason = 'timeout';
      if (r.status !== 0 || r.error) throw Error(reason);
      return r.stdout;
    }
    const ssh = (body: string, ms?: number) => call('ssh', [host, 'pwsh', '-NoProfile', '-NonInteractive',
      '-EncodedCommand', Buffer.from("$ErrorActionPreference='Stop';" + body, 'utf16le').toString('base64')], ms);
    const main = p.main_root + '/runner';
    const probe = ssh(`if (!$IsWindows) { exit 1 }
      if (!(Test-Path '${p.shared_modules}' -PathType Container)) { 'shared_modules'; return }
      if (!(Test-Path '${p.main_root}' -PathType Container)) { 'main_root'; return }
      if (!(Test-Path '${p.bun_exe}' -PathType Leaf)) { 'bun_exe'; return }
      if ((Test-Path '${main}/.runner-sha') -and (Test-Path '${main}/node_modules') -and
          (Test-Path '${main}/src/ux-sim/simkit/run.ts')) { Get-Content '${main}/.runner-sha' }`).trim();
    if (['shared_modules', 'main_root', 'bun_exe'].includes(probe)) return { reason: 'host-not-prepared:' + probe };
    reason = 'source';
    const sha = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
    if (!SHA40.test(sha)) throw Error(reason);
    const staging = mkdtempSync(join(tmpdir(), 'win-receipt-'));
    local = staging;
    const files: string[] = [];
    function archive(name: string, commit: string) {
      const path = join(staging, name + '.tar');
      git('archive', '--format=tar', '--output=' + path, commit, '--', '.', ...p.archive_exclude.map(x => ':(exclude)' + x));
      files.push(path);
    }
    if (probe !== sha) archive('main', sha);
    const dir = p.remote_root + '/' + randomUUID();
    const reports = p.remote_root + '/' + randomUUID();
    const runner = join(local, 'run.ps1');
    const launcher = join(local, 'scene.mjs');
    // ps1-encoding: not-ps1 JavaScript scene launcher
    writeFileSync(launcher, sceneLauncher);
    files.push(launcher);
    archive('source', pr.head);
    writePs1File(runner, "$ErrorActionPreference='Stop'\n" + script(dir, reports, p, work, sha, probe !== sha));
    cleanup = () => {
      ssh(`${removeTree(dir + '/source')}
        if (Test-Path '${reports}') { Remove-Item -LiteralPath '${reports}' -Recurse -Force }
        if (Test-Path '${dir}') { Remove-Item -LiteralPath '${dir}' -Recurse -Force }`, timeout);
    };
    ssh(`New-Item -Type Directory -Path '${dir}' -Force | Out-Null`);
    call('scp', [...files, runner, host + ':' + dir + '/']);
    const raw = ssh(`& '${dir}/run.ps1'`);
    reason = 'invalid-evidence';
    if (work.tests.length) {
      const { byFile, pass, fail } = JSON.parse(raw);
      const counts = work.tests.map(file => byFile?.[file] ?? 0);
      if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error(reason);
      const missing = counts.filter(n => !n).length;
      if (missing) {
        outcome.reason = 'uncovered:' + missing;
        outcome.handoff = p.handoff.ko;
        return outcome;
      }
      if (counts.reduce((sum, n) => sum + n, 0) !== pass + fail) throw Error(reason);
    }
    const evidence = parseEvidence(raw, !!work.tests.length, work.scenes.length);
    if (!evidence) throw Error(reason);
    reason = 'record';
    if (o.store.decide(pr) !== 'missing') return { reason: 'already-recorded' };
    o.store.write({ pr: pr.number, head: pr.head, host, ...evidence });
    Object.assign(outcome, { reason: evidence.result, summary: evidence.summary });
  } catch { outcome.reason = reason; }
  finally {
    try { cleanup?.(); } catch { outcome.cleanup = 'remote-failed'; }
    if (local) rmSync(local, { recursive: true, force: true });
  }
  return outcome;
}
