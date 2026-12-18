// A tick owns a separate lock and journal. Only this journal can attest paired failures for waiver carry.
import { writePs1File } from '../platform/win-ps1-write.js';
import { Glob, Transpiler } from 'bun';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { acquireLock, landHome, readLedger, type PrInfo } from './land-graph.js';
import { winPolicy, type winStore } from './win-real-machine.js';
import { baseSnapshot, guest, prlRun, prlVmLock, withSnapshot, type CarrierSh, type PrlRun } from './win-scenario-prlctl-transport.js';

type Limits = Record<'timeout_sec' | 'max_attempts' | 'backoff_sec' | 'tests_per_pr_max', number>;
type Policy = Limits & {
  limits: Limits; host_role: string; host_tag: string; remote_root: string; shared_modules: string; main_root: string; bun_exe: string;
  archive_exclude: string[]; scene_worlds: string[]; git_buffer_bytes: number; handoff: { ko: string; en: string };
  prl: PrlPolicy;
};
/** WIN-TEST-HOST-PARALLELS-REGISTER: a ledger host that carries a Parallels Windows VM (tags name the VM and its base snapshot). */
type PrlPolicy = {
  vm_tag: string; snapshot_tag: string; host_share: string; guest_share: string; deny_guest_paths: string[]; pwsh: string; lock_dir: string; lock_ttl_sec: number;
  exec_retry: { tries: number; base_ms: number; max_ms: number }; ready_settle: number;
  x64_sensitive: { paths: string[]; labels: string[]; markers: string[] };
};
/** The transport options every Parallels caller uses (CLI scenario · fanout · vm-probe). */
export function prlTransportOptions(p = runnerPolicy()) {
  return { retry: { tries: p.prl.exec_retry.tries, baseMs: p.prl.exec_retry.base_ms, maxMs: p.prl.exec_retry.max_ms },
    settle: p.prl.ready_settle, denyGuestPaths: p.prl.deny_guest_paths, share: { hostShare: p.prl.host_share, guestShare: p.prl.guest_share } };
}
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
  const x = p.prl;
  if (!x || ![x.vm_tag, x.snapshot_tag].every(t => /^[a-z][a-z0-9-]{0,30}$/.test(t)) || x.vm_tag === x.snapshot_tag ||
      !/^[\w.-]+(?:\/[\w.-]+)*$/.test(x.host_share) || x.host_share.split('/').some(s => s === '..' || s === '.') ||
      ![x.guest_share, ...(x.deny_guest_paths ?? [])].every(g => /^\\\\[\w.-]+(?:\\[\w.-]+)+$/.test(g)) ||
      !x.deny_guest_paths?.length || !/^[\w.-]+$/.test(x.pwsh) || !/^[\w.-]+$/.test(x.lock_dir) ||
      !Number.isSafeInteger(x.lock_ttl_sec) || x.lock_ttl_sec < p.timeout_sec + 600 ||
      ![x.exec_retry?.tries, x.exec_retry?.base_ms, x.exec_retry?.max_ms, x.ready_settle].every(n => Number.isSafeInteger(n) && n! >= 0) ||
      x.exec_retry.tries < 1 || x.exec_retry.tries > 10 || x.exec_retry.max_ms > 60_000 || x.ready_settle < 1 || x.ready_settle > 5 ||
      !['paths', 'labels', 'markers'].every(k => Array.isArray(x.x64_sensitive?.[k as 'paths']) &&
        x.x64_sensitive[k as 'paths'].every(v => typeof v === 'string' && v.length))) throw Error('runner policy');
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
$r = @{pass=0;fail=0;green=0;red=0;failures=@()}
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
    foreach ($case in $suite.SelectNodes('.//testcase[failure or error]')) {
      $name = $case.GetAttribute('name')
      if (![string]::IsNullOrWhiteSpace($name)) {
        $r.failures += ConvertTo-Json -Compress -InputObject @('test',$file,$case.GetAttribute('classname'),$name)
      }
    }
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
elseif ($receipt.verdict -eq 'red') { $r.red++; $r.failures += 'scene:${ref}' }
else { exit 1 }`).join('\n')}
$r | ConvertTo-Json -Compress`;
}

type Host = Pick<HostFact, 'host' | 'health' | 'tags' | 'roles' | 'hq' | 'paid' | 'paidApproved' | 'registryHealth'>;
type Remote = (cmd: 'ssh' | 'scp', args: string[], timeout: number) => { status: number | null; stdout: string; error?: NodeJS.ErrnoException };
type Input = {
  root: string; repo: string; store: ReturnType<typeof winStore>; open: () => PrInfo[];
  pr?: number; hosts?: () => readonly Host[]; remote?: Remote; now?: () => number;
  /** prlctl on a VM carrier (default: ssh <carrier> prlctl … · tests inject a fake). */
  prl?: (carrier: string) => PrlRun;
};
type Measurement = { head: string; base: string; hostKind: string; failures: string[] };
type Pair = { writer: 'win-receipt-runner'; main: Measurement; topic: Measurement };
type Row = { pair?: Pair; at: string; pr: number; head: string; reason: string; attempt: number; summary?: string; handoff?: string; arch?: string;
  /** 'prl' = measured on a Parallels guest: a single pass/fail measurement that never attests a baseline (no pair · no carry). */
  machine?: 'prl' };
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

export async function runOnce(o: Input) {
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
    let waiting: { reason: string; pr: number; head: string } | undefined;
    for (const [n, item] of [...pending].sort((a, b) => Date.parse(a[1].since) - Date.parse(b[1].since))) {
      const pr = open.get(n);
      if (!pr || pr.head !== item.head || pr.state !== 'OPEN' || pr.draft || pr.crossRepo || o.store.decide(pr) !== 'missing') continue;
      const last = previous.get(n + '/' + item.head);
      if (last && (last.handoff || last.reason === 'pass' || last.reason === 'fail' ||
        now() - Date.parse(last.at) < p.backoff_sec * 1000)) continue;
      const attempt = (last?.attempt ?? 0) + 1;
      const outcome = await execute(o, pr, p);
      // Waits spend no attempt, no backoff and never hand off: vm-busy = another run owns the VM (the next tick retries ·
      // nothing else can use it now) · x64-wait = no confirmed x86_64 host for an x64-sensitive PR (the next PR may still run).
      if (outcome.reason === 'vm-busy') return { reason: 'vm-busy', pr: n, head: pr.head };
      if (outcome.reason === 'x64-wait') { waiting = { reason: 'x64-wait', pr: n, head: pr.head }; continue; }
      const row: Row = { at: new Date(now()).toISOString(), pr: n, head: pr.head, attempt, ...outcome };
      if (!row.summary && attempt >= p.max_attempts) row.handoff = p.handoff.ko;
      // ps1-encoding: not-ps1 runner journal JSON lines
      appendFileSync(journal, JSON.stringify(row) + '\n', { mode: 0o600 });
      return row;
    }
    return waiting ?? { reason: 'idle' };
  } finally { unlock(); }
}

// The manual receipt doors never write this journal. Read the latest attempt only.
export function matchesRunnerBaseline(root: string, pr: number, head: string, base: string): boolean {
  try {
    const rows = readFileSync(runnerJournal(root), 'utf8').trimEnd().split('\n');
    for (const line of rows.reverse()) {
      const row: Row = JSON.parse(line);
      if (row.pr !== pr || row.head !== head) continue;
      if (row.reason !== 'fail' || row.machine === 'prl' || row.pair?.writer !== 'win-receipt-runner') return false;
      const { main, topic } = row.pair;
      const valid = (m: Measurement) => m.base === base && m.hostKind === runnerPolicy().host_tag &&
        Array.isArray(m.failures) && m.failures.length > 0 && m.failures.every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x));
      return main.head === base && topic.head === head && valid(main) && valid(topic) &&
        topic.failures.every(x => main.failures.includes(x));
    }
  } catch { return false; }
  return false;
}

function failureIds(raw: string): string[] | undefined {
  const { failures, fail, red } = JSON.parse(raw);
  if (!Array.isArray(failures) || !failures.length || failures.length !== fail + red ||
      !failures.every(x => typeof x === 'string' && x.trim())) return;
  return failures.map(x => createHash('sha256').update(x).digest('hex'));
}

const tagValue = (h: Host, axis: string) => {
  const v = (h.tags ?? []).filter(t => t.startsWith(axis + ':')).map(t => t.slice(axis.length + 1));
  return v.length === 1 ? v[0]! : null;
};
/** Where a PR's Windows run goes: a plain Windows host (ssh · pwsh) or a VM carrier (Parallels on a ledger host). */
export type WinTarget =
  | { kind: 'ssh'; host: string; arch: string | null }
  | { kind: 'prl'; host: string; vm: string; snapshot: string; arch: string | null };

/** x64-sensitive rows (WIN-TEST-HOST-PARALLELS-REGISTER E2): a policy path glob, a label, or a marker in the title/body. */
export function x64Sensitive(pr: Pick<PrInfo, 'files' | 'labels' | 'title' | 'body'>, p = runnerPolicy()) {
  const x = p.prl.x64_sensitive;
  return pr.files.some(f => x.paths.some(g => new Glob(g).match(f))) || (pr.labels ?? []).some(l => x.labels.includes(l)) ||
    x.markers.some(m => (pr.title + '\n' + (pr.body ?? '')).includes(m));
}

/** Parallels is the default Windows machine (대표 12-18 · Azure cost) — an x64-sensitive PR never goes to an arm64 VM and waits for
 *  an x64 host instead. Host facts only: tags carry the VM name, base snapshot name and arch · no host literal in code. */
export function pickTarget(hosts: readonly Host[], p: ReturnType<typeof runnerPolicy>, x64: boolean): WinTarget | { reason: 'no-host' | 'x64-wait' } {
  const usable = (h: Host) => !h.hq && (!h.paid || h.paidApproved) && h.health === 'healthy' &&
    (!h.registryHealth || h.registryHealth === 'ready') && /^[a-zA-Z0-9][\w.-]*$/.test(h.host) &&
    ((h.tags ?? []).includes('role:' + p.host_role) || h.roles.some(r => r === p.host_role));
  const name = /^[\w{}][\w .{}-]{0,79}$/;   // «Windows 11» allowed · prlRun quotes every argument
  const vms: WinTarget[] = [];
  const plain: WinTarget[] = [];
  for (const h of hosts) {
    if (!usable(h)) continue;
    const vm = tagValue(h, p.prl.vm_tag), snapshot = tagValue(h, p.prl.snapshot_tag), arch = tagValue(h, 'arch');
    if (vm && snapshot && name.test(vm) && name.test(snapshot)) vms.push({ kind: 'prl', host: h.host, vm, snapshot, arch });
    else if (h.tags?.includes(p.host_tag)) plain.push({ kind: 'ssh', host: h.host, arch });
  }
  if (!x64) return vms[0] ?? plain[0] ?? { reason: 'no-host' };
  // An x64 row needs a host CONFIRMED x86_64 (arch tag) — unknown arch is not x64 proof, and a VM never is (Apple silicon).
  // None = wait (not a failed attempt): the row stays held for the x64 path.
  return plain.find(t => t.arch === 'x86_64') ?? { reason: 'x64-wait' };
}

type Outcome = { reason: string; summary?: string; cleanup?: string; handoff?: string; arch?: string; restore?: string; pair?: Pair; machine?: 'prl' };
/** One remote Windows: run a PowerShell body (stdout back) · put files into a guest folder. */
type Endpoint = { exec(body: string, ms?: number): string; send(files: string[], dir: string): void;
  /** true = the guest folder goes with the snapshot revert (no guest cleanup call after the VM is suspended). */
  reverts?: boolean;
  /** Extra probe lines that answer a not-prepared word before the common checks. */
  preflight?: string };
type Evidence = NonNullable<ReturnType<typeof parseEvidence>>;

async function execute(o: Input, pr: PrInfo, p: Policy): Promise<Outcome> {
  let reason = 'no-host';
  let local: string | undefined;
  const cleanups: (() => void)[] = [];
  const outcome: Outcome = { reason };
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
    const planned = plan(git, pr, p);
    if ('reason' in planned) return { ...planned, handoff: p.handoff.ko };
    const work: Plan = planned;   // a plain Plan: the nested run() closure does not keep the narrowing
    if (!work.tests.length && !work.scenes.length) return { reason: 'no-tests' };
    const target = pickTarget(o.hosts?.() ?? resourceFacts({ fresh: true }).hosts, p, x64Sensitive(pr, p));
    if ('reason' in target) return { reason: target.reason };
    const host = target.host;
    const remote: Remote = o.remote ?? ((cmd, args, timeout) => spawnSync(cmd, args, { encoding: 'utf8', timeout }));
    function call(cmd: 'ssh' | 'scp', args: string[], ms = remaining()) {
      reason = cmd;
      const r = remote(cmd, ['-o', 'BatchMode=yes', ...args], ms);
      if (r.error?.code === 'ETIMEDOUT') reason = 'timeout';
      if (r.status !== 0 || r.error) throw Error(reason);
      return r.stdout;
    }
    const staging = mkdtempSync(join(tmpdir(), 'win-receipt-'));
    local = staging;

    /** Everything after target choice, on one endpoint. Returns the evidence or an early outcome (never writes a receipt). */
    function run(at: Endpoint): { evidence: Evidence; pair?: Pair } | { outcome: Outcome } {
      const main = p.main_root + '/runner';
      const probe = at.exec(`if (!$IsWindows) { exit 1 }${at.preflight ?? ''}
      if (!(Test-Path '${p.shared_modules}' -PathType Container)) { 'shared_modules'; return }
      if (!(Test-Path '${p.main_root}' -PathType Container)) { 'main_root'; return }
      if (!(Test-Path '${p.bun_exe}' -PathType Leaf)) { 'bun_exe'; return }
      if ((Test-Path '${main}/.runner-sha') -and (Test-Path '${main}/node_modules') -and
          (Test-Path '${main}/src/ux-sim/simkit/run.ts')) { Get-Content '${main}/.runner-sha' }`).trim();
      if (['shared_modules', 'main_root', 'bun_exe', 'home_share'].includes(probe)) return { outcome: { reason: 'host-not-prepared:' + probe } };
      reason = 'source';
      const sha = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
      if (!SHA40.test(sha)) throw Error(reason);
      // #46942 SMART-RECEIPT-COMMON: measure the topic; on a RED with named failures, measure its merge-base on the same machine
      // so the journal can attest «the same failures already on main» (paired evidence for waiver carry).
      const measure = (commit: string, refresh: boolean) => {
        const files: string[] = [];
        function archive(name: string, commit: string) {
          const path = join(staging, name + '.tar');
          git('archive', '--format=tar', '--output=' + path, commit, '--', '.', ...p.archive_exclude.map(x => ':(exclude)' + x));
          files.push(path);
        }
        if (refresh) archive('main', sha);
        const dir = p.remote_root + '/' + randomUUID();
        const reports = p.remote_root + '/' + randomUUID();
        const runner = join(staging, 'run.ps1');
        const launcher = join(staging, 'scene.mjs');
        // ps1-encoding: not-ps1 JavaScript scene launcher
        writeFileSync(launcher, sceneLauncher);
        files.push(launcher);
        archive('source', commit);
        writePs1File(runner, "$ErrorActionPreference='Stop'\n" + script(dir, reports, p, work, sha, refresh));
        if (!at.reverts) cleanups.push(() => {
          at.exec(`${removeTree(dir + '/source')}
          if (Test-Path '${reports}') { Remove-Item -LiteralPath '${reports}' -Recurse -Force }
          if (Test-Path '${dir}') { Remove-Item -LiteralPath '${dir}' -Recurse -Force }`, timeout);
        });
        at.send([...files, runner], dir);
        const raw = at.exec(`& '${dir}/run.ps1'`);
        reason = 'invalid-evidence';
        if (work.tests.length) {
          const { byFile, pass, fail } = JSON.parse(raw);
          const counts = work.tests.map(file => byFile?.[file] ?? 0);
          if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) throw Error(reason);
          const missing = counts.filter(n => !n).length;
          if (missing) return { missing } as const;
          if (counts.reduce((sum, n) => sum + n, 0) !== pass + fail) throw Error(reason);
        }
        const evidence = parseEvidence(raw, !!work.tests.length, work.scenes.length);
        if (!evidence) throw Error(reason);
        return { evidence, failures: failureIds(raw) };
      };
      const topic = measure(pr.head, probe !== sha);
      if ('missing' in topic) return { outcome: { reason: 'uncovered:' + topic.missing, handoff: p.handoff.ko } };
      let pair: Pair | undefined;
      // OP 12-18 r1f: a Parallels guest is not reverted between the two measurements, so a base run there could inherit the topic's
      // guest state — Parallels receipts are a single pass/fail measurement only (no pair → no baseline waiver carry · fail-closed).
      if (!at.reverts && topic.evidence.result === 'fail' && topic.failures) {
        // Never lose the original RED if the baseline is unavailable or times out.
        try {
          const base = git('merge-base', sha, pr.head).trim();
          if (!SHA40.test(base)) throw Error('base');
          const main = measure(base, false);
          if (!('missing' in main) && main.failures && main.evidence.result === 'fail') {
            pair = { writer: 'win-receipt-runner',
              topic: { head: pr.head, base, hostKind: p.host_tag, failures: topic.failures },
              main: { head: base, base, hostKind: p.host_tag, failures: main.failures } };
          }
        } catch { /* no paired evidence */ }
      }
      return { evidence: topic.evidence, pair };
    }

    let done: ReturnType<typeof run> | undefined;
    if (target.kind === 'ssh') {
      const exec = (body: string, ms?: number) => call('ssh', [host, 'pwsh', '-NoProfile', '-NonInteractive',
        '-EncodedCommand', Buffer.from("$ErrorActionPreference='Stop';" + body, 'utf16le').toString('base64')], ms);
      done = run({
        exec,
        send(files, dir) {
          exec(`New-Item -Type Directory -Path '${dir}' -Force | Out-Null`);
          call('scp', [...files, host + ':' + dir + '/']);
        },
      });
    } else {
      // Parallels: files cross through the carrier's shared folder (policy host_share ↔ guest_share), commands through prlctl exec.
      const prl = (o.prl ?? prlRun)(host);
      const sh: CarrierSh = cmd => {
        const r = remote('ssh', ['-o', 'BatchMode=yes', host, cmd], Math.min(30_000, remaining()));
        return { status: r.error ? null : r.status, stdout: r.stdout ?? '' };
      };
      const lock = prlVmLock(target, { run: prl, sh, dir: p.prl.lock_dir, ttlSec: p.prl.lock_ttl_sec });
      if ('reason' in lock) return { reason: lock.reason };
      try {
        reason = 'prl-snapshot-list';
        const base = baseSnapshot(prl, target.vm, target.snapshot);
        if ('reason' in base) return { reason: base.reason, handoff: p.handoff.ko };
        const id = randomUUID();
        const hostDir = p.prl.host_share + '/' + id;
        const guestDir = p.prl.guest_share + '\\' + id;
        let made = false;
        let n = 0;
        const share = (files: string[]) => {
          if (!made) { call('ssh', [host, 'mkdir', '-p', '--', hostDir]); made = true; cleanups.push(() => call('ssh', [host, 'rm', '-rf', '--', hostDir], timeout)); }
          call('scp', [...files, host + ':' + hostDir + '/']);
        };
        const exec = (body: string, ms = remaining()) => {
          const name = `step-${++n}.ps1`;
          writePs1File(join(staging, name), "$ErrorActionPreference='Stop'\n" + body);
          share([join(staging, name)]);
          reason = 'prl-exec';
          const r = prl(['exec', target.vm, '--current-user', p.prl.pwsh, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', guestDir + '\\' + name], ms);
          if (r.timedOut) reason = 'timeout';
          if (r.status !== 0 || r.timedOut) throw Error(reason);
          return r.stdout;
        };
        reason = 'prl-resume';
        const out = await withSnapshot({ host, vm: target.vm, snapshot: base.id }, prl, async () => {
          reason = 'prl-guest';
          await guest(prl, target.vm, remaining()).ready(Math.min(90_000, remaining()));
          return run({
            exec, reverts: true,
            // OP 12-18: only the dedicated share — a guest that sees the carrier's home (or all disks) is refused, not used.
            preflight: '\n      ' + p.prl.deny_guest_paths.map(g => `if (Test-Path -LiteralPath '${g}') { 'home_share'; return }`).join('\n      '),
            send(files, dir) {
              share(files);
              exec(`New-Item -Type Directory -Path '${dir}' -Force | Out-Null
              foreach ($f in @(${files.map(f => "'" + posix.basename(f.replace(/\\/g, '/')) + "'").join(',')})) {
                Copy-Item -LiteralPath (Join-Path '${guestDir}' $f) -Destination '${dir}' }`);
            },
          });
        });
        // E1: no restore = no receipt, whatever the guest said · OP gets the VM state.
        if (!out.restore.ok) return { reason: 'prl-restore', restore: out.restore.state, handoff: p.handoff.ko, arch: target.arch ?? undefined };
        if (!('value' in out)) throw Error(reason);
        done = out.value;
      } finally { lock.unlock(); }
    }
    if (!done) throw Error(reason);
    if ('outcome' in done) return done.outcome;
    const { evidence, pair } = done;
    reason = 'record';
    if (o.store.decide(pr) !== 'missing') return { reason: 'already-recorded' };
    const arch = target.arch === 'arm64' || target.arch === 'x86_64' ? target.arch : undefined;
    o.store.write({ pr: pr.number, head: pr.head, host, ...evidence, ...(arch ? { arch } : {}) });
    Object.assign(outcome, { reason: evidence.result, summary: evidence.summary, ...(arch ? { arch } : {}), ...(pair ? { pair } : {}),
      ...(target.kind === 'prl' ? { machine: 'prl' as const } : {}) });
  } catch { outcome.reason = reason; }
  finally {
    for (const c of cleanups.reverse()) { try { c(); } catch { outcome.cleanup = 'remote-failed'; } }
    if (local) rmSync(local, { recursive: true, force: true });
  }
  return outcome;
}
