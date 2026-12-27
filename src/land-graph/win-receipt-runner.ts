// A tick owns a separate lock and journal. Only this journal can attest paired failures for waiver carry.
import { writePs1File } from '../platform/win-ps1-write.js';
import { Glob, Transpiler } from 'bun';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { parse } from 'yaml';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { SHA40 } from '../kit/smart-merge/delta.js';
import { recordFailure } from '../kit/failure-inbox/index.js';
import { acquireLock, landHome, readLedger, type PrInfo } from './land-graph.js';
import { winPolicy, type winStore } from './win-real-machine.js';
import { baseSnapshot, guest, prlRun, prlVmLock, withSnapshot, type CarrierSh, type PrlRun } from './win-scenario-prlctl-transport.js';
import { prlTransportOptions, runnerPolicy, type Policy } from './win-receipt-runner-policy.js';
import { pickPrTarget, type Host } from './win-receipt-runner-target.js';
import { machineRetryHandoff } from './machine-retry-handoff.js';

// HOT-FILE-SPLIT-WIN-RECEIPT-RUNNER — the policy and target sections live in their own modules; this file keeps the run.
export { prlTransportOptions, runnerPolicy } from './win-receipt-runner-policy.js';
export { pickTarget, x64Sensitive, type WinTarget } from './win-receipt-runner-target.js';

type Scene = { ref: string; module: string };
type Plan = { tests: string[]; scenes: Scene[] };
type Git = (...args: string[]) => string;
/** The files named «<commit>:<path>», read by one process: a plan reads some hundred of them, and a run comes every minute. */
export function readBlobs(names: readonly string[], batch: (input: string) => Buffer): string[] {
  if (!names.length) return [];
  const out = batch(names.join('\n') + '\n');
  let at = 0;
  return names.map(name => {
    const end = out.indexOf('\n', at), size = / blob (\d+)$/.exec(out.toString('utf8', at, end))?.[1];
    if (end < 0 || size === undefined) throw Error('unread:' + name);
    at = end + 1 + Number(size) + 1;
    return out.toString('utf8', end + 1, at - 1);
  });
}
type GitInput = (input: string, ...args: string[]) => Buffer;

/** The text of many `commit:path` names from one git process (WIN-RECEIPT-PLAN-BATCH: one `git show` per scene file kept 0.3 cores busy). */
function readAll(cat: GitInput, names: readonly string[], fileMax: number): Map<string, string> {
  const texts = new Map<string, string>();
  if (!names.length) return texts;
  const out = cat(names.map(n => n + '\n').join(''), 'cat-file', '--batch');
  let at = 0;
  for (const name of names) {
    const end = out.indexOf(10, at), size = Number(/^[0-9a-f]{40,64} blob (\d+)$/.exec(out.toString('utf8', at, end))?.[1]);
    if (end < 0 || !Number.isInteger(size) || size > fileMax || out[end + 1 + size] !== 10) throw Error('source unreadable');
    texts.set(name, out.toString('utf8', end + 1, end + 1 + size));
    at = end + size + 2; // the header's newline and the one after the content
  }
  return texts;
}

/** The two git doors of a plan. The limit is per file: one process that prints many files gets room for all of them. */
export function planGit(repo: string, fileMax: number, remaining: () => number, timedOut: () => void): { git: Git; cat: GitInput } {
  const run = (args: string[], input?: string) => {
    const files = input === undefined ? 1 : input.split('\n').length;
    const r = spawnSync('git', args, { cwd: repo, timeout: remaining(), maxBuffer: fileMax * files, ...(input === undefined ? {} : { input }) });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') timedOut();
    if (r.error || (r.status !== 0 && !(args[0] === 'grep' && r.status === 1))) throw Error('source');
    return r.stdout;
  };
  return { git: (...args) => run(args).toString('utf8'), cat: (input, ...args) => run(args, input) };
}

/** Which tests and scenes measure this PR on Windows. At most five git processes, however many scenes name a changed file. */
export function planWinReceipt(git: Git, cat: GitInput, pr: PrInfo, p: Policy): Plan | { reason: string } {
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
  const inWorld = (kind: 'sim-world' | 'worlds/packs', world: string) => 'src/ux-sim/' + kind + '/' + world + '/';
  // Read the selected commit, including its scene registrations, never the HQ checkout.
  const holding = (needles: Iterable<string>, dirs: string[]) => git('grep', '-l', '-F', ...[...new Set(needles)].flatMap(n => ['-e', n]), pr.head, '--', ...dirs).split('\n').filter(Boolean);
  const pathOf = (hit: string) => hit.slice(pr.head.length + 1);
  const imports = new Map<string, string[]>();
  if (modules.size && p.scene_worlds.length) {
    const hits = holding([...modules.keys()].map(m => posix.basename(m)), p.scene_worlds.map(w => inWorld('sim-world', w)))
      .filter(hit => { const file = pathOf(hit); return safe(file) && file.endsWith('.ts') && !file.endsWith('.test.ts'); });
    for (const [hit, text] of readAll(cat, hits, p.git_buffer_bytes)) {
      const file = pathOf(hit);
      const covered = scanner.scanImports(text)
        .filter(i => i.path.startsWith('.'))
        .map(i => modules.get(posix.join(posix.dirname(file), i.path).replace(/\.[jt]sx?$/, '')))
        .filter((f): f is string => !!f);
      if (covered.length) imports.set(file, covered);
    }
  }
  if (imports.size) {
    const shards = readAll(cat, holding(imports.keys(), p.scene_worlds.map(w => inWorld('worlds/packs', w))).filter(hit => hit.endsWith('.yaml')), p.git_buffer_bytes);
    for (const world of p.scene_worlds) for (const [shard, text] of shards) {
      if (!pathOf(shard).startsWith(inWorld('worlds/packs', world))) continue;
      for (const s of parse(text).scenarios ?? []) {
        const covered = typeof s.module === 'string' && s.module.startsWith(inWorld('sim-world', world)) ? imports.get(s.module) : undefined;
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
elseif ($receipt.verdict -eq 'red') {
  $r.red++
  $failed = @($receipt.runs | Where-Object { $_.status -eq 'fail' } | ForEach-Object {
    $v = ($_.verdicts.PSObject.Properties | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ','
    ConvertTo-Json -Compress -InputObject @('scene','${ref}',$_.scene,$_.seed,$v,$_.firstDiff)
  })
  if (!$failed.Count) {
    $failed = @($receipt.why | Where-Object { ![string]::IsNullOrWhiteSpace($_) } | ForEach-Object {
      ConvertTo-Json -Compress -InputObject @('scene','${ref}',$_)
    })
  }
  if (!$failed.Count) { exit 1 }
  $r.failures += $failed
}
else { exit 1 }`).join('\n')}
$r | ConvertTo-Json -Compress`;
}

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

function readRunnerJournal(journal: string) {
  const previous = new Map<string, Row>();
  if (existsSync(journal)) for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
    const row: Row = JSON.parse(line);
    if (row.reason === 'no-host') continue;
    const key = row.pr + '/' + row.head;
    row.attempt = (previous.get(key)?.attempt ?? 0) + 1;
    previous.set(key, row);
  }
  return previous;
}

function isJournalSettledOrWaiting(last: Row | undefined, nowMs: number, p: Policy) {
  return !!last && (Boolean(last.handoff) || last.reason === 'pass' || last.reason === 'fail' ||
    nowMs - Date.parse(last.at) < p.backoff_sec * 1000);
}

function deliverRunnerHandoff(root: string, row: Row, p: Policy) {
  if (row.handoff) machineRetryHandoff(root, 'windows', `${row.pr}/${row.head}`, row.reason, p.handoff.en);
}

function appendJournalRow(root: string, journal: string, previous: Map<string, Row>, pr: Pick<PrInfo, 'number' | 'head'>, atMs: number, outcome: Outcome, p: Policy) {
  const key = pr.number + '/' + pr.head;
  const attempt = (previous.get(key)?.attempt ?? 0) + 1;
  const row: Row = { at: new Date(atMs).toISOString(), pr: pr.number, head: pr.head, attempt, ...outcome };
  if (!row.summary && attempt >= p.max_attempts) row.handoff = p.handoff.ko;
  // ps1-encoding: not-ps1 runner journal JSON lines
  appendFileSync(journal, JSON.stringify(row) + '\n', { mode: 0o600 });
  previous.set(key, row);
  deliverRunnerHandoff(root, row, p);
  return row;
}

type QueueInput = Pick<Input, 'root' | 'open' | 'store'>;

function windowsQueue(o: QueueInput, p: Policy, previous = readRunnerJournal(runnerJournal(o.root))) {
  const pending = pendingWindows(o.root);
  if (!winPolicy().enabled || !pending.size) return [];
  const open = new Map(o.open().map(pr => [pr.number, pr]));
  return [...pending].flatMap(([n, item]) => {
    const pr = open.get(n), last = previous.get(n + '/' + item.head);
    if (!pr || pr.head !== item.head || pr.state !== 'OPEN' || pr.draft || pr.crossRepo ||
        last?.handoff || last?.reason === 'pass' || last?.reason === 'fail' ||
        (last && last.attempt >= p.max_attempts) || o.store.inspect(pr) !== 'missing') return [];
    return [{ pr, last, since: Date.parse(item.since) }];
  }).sort((a, b) => a.since - b.since);
}

function queueAge(queue: ReturnType<typeof windowsQueue>, at: number) {
  const oldest = queue[0]?.since;
  return { queued: queue.length, oldestAgeMin: oldest === undefined || !Number.isFinite(oldest)
    ? null : Math.max(0, Math.floor((at - oldest) / 60_000)) };
}

export function winQueueAge(o: QueueInput, at: number) {
  return queueAge(windowsQueue(o, runnerPolicy()), at);
}

export async function runOnce(o: Input) {
  const now = o.now ?? Date.now;
  const unlock = acquireLock(o.root, now(), undefined, 'win-receipt.lock');
  if (!unlock) return { reason: 'locked' };
  try {
    const p = runnerPolicy();
    const journal = runnerJournal(o.root);
    const previous = readRunnerJournal(journal);
    const queue = windowsQueue(o, p, previous);
    const pending = pendingWindows(o.root, o.pr);
    const open = new Map(o.open().map(pr => [pr.number, pr]));
    for (const [n, item] of pending) {
      const pr = open.get(n), row = previous.get(n + '/' + item.head);
      if (row && pr && pr.head === item.head && pr.state === 'OPEN' && !pr.draft && !pr.crossRepo && o.store.inspect(pr) === 'missing')
        deliverRunnerHandoff(o.root, row, p);
    }
    let waiting: { reason: string; pr: number; head: string } | undefined;
    for (const { pr, last } of queue) {
      const n = pr.number;
      if (o.pr !== undefined && o.pr !== n) continue;
      const hosts = o.hosts?.() ?? resourceFacts({ fresh: true }).hosts;
      const target = pickPrTarget(hosts, p, pr);
      if ('reason' in target && target.reason === 'no-host') return { reason: 'no-host', pr: n, head: pr.head, ...queueAge(queue, now()) };
      if (isJournalSettledOrWaiting(last, now(), p)) continue;
      const outcome = await execute({ ...o, hosts: () => hosts }, pr, p);
      if (outcome.reason === 'no-host') return { reason: 'no-host', pr: n, head: pr.head, ...queueAge(queue, now()) };
      // Waits spend no attempt, no backoff and never hand off: vm-busy = another run owns the VM (the next tick retries ·
      // nothing else can use it now) · x64-wait = no confirmed x86_64 host for an x64-sensitive PR (the next PR may still run).
      if (outcome.reason === 'suppressed') continue;
      if (outcome.reason === 'vm-busy') return { reason: 'vm-busy', pr: n, head: pr.head };
      if (outcome.reason === 'x64-wait') { waiting = { reason: 'x64-wait', pr: n, head: pr.head }; continue; }
      return appendJournalRow(o.root, journal, previous, pr, now(), outcome, p);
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

export function failureIds(raw: string): string[] | undefined {
  const { failures, fail, red } = JSON.parse(raw);
  if (!Array.isArray(failures) || !failures.length ||
      (red ? failures.length < fail + red : failures.length !== fail) ||
      !failures.every(x => typeof x === 'string' && x.trim()) ||
      (red && failures.some(x => x.startsWith('scene:')))) return;
  return failures.map(x => createHash('sha256').update(x).digest('hex'));
}

type Outcome = { reason: string; summary?: string; cleanup?: string; handoff?: string; arch?: string; restore?: string; pair?: Pair; machine?: 'prl' };
/** One remote Windows: run a PowerShell body (stdout back) · put files into a guest folder. */
type Endpoint = { exec(body: string, ms?: number): string; send(files: string[], dir: string): void;
  /** true = the guest folder goes with the snapshot revert (no guest cleanup call after the VM is suspended). */
  reverts?: boolean;
  /** Extra probe lines that answer a not-prepared word before the common checks. */
  preflight?: string };
type Evidence = NonNullable<ReturnType<typeof parseEvidence>>;

function isCarrierIncidentReason(reason: string) {
  return reason !== 'pass' && reason !== 'fail' && reason !== 'already-recorded' && reason !== 'suppressed' &&
    reason !== 'vm-busy' && reason !== 'x64-wait' && !reason.startsWith('uncovered:') && !reason.startsWith('over-cap:');
}

async function execute(o: Input, pr: PrInfo, p: Policy, recheck = false): Promise<Outcome> {
  let hostTarget: { kind: 'ssh' | 'prl'; host: string } | undefined;
  const runTarget = async (): Promise<Outcome> => {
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
    const { git, cat } = planGit(o.repo, p.git_buffer_bytes, remaining, () => { reason = 'timeout'; });
    if (recheck) {
      try { git('cat-file', '-e', pr.head + '^{commit}'); }
      catch { git('fetch', '--no-tags', 'origin', 'refs/pull/' + pr.number + '/head'); }
    }
    const planned = planWinReceipt(git, cat, pr, p);
    if ('reason' in planned) return { ...planned, handoff: p.handoff.ko };
    const work: Plan = planned;   // a plain Plan: the nested run() closure does not keep the narrowing
    if (!work.tests.length && !work.scenes.length) return { reason: 'no-tests' };
    const target = pickPrTarget(o.hosts?.() ?? resourceFacts({ fresh: true }).hosts, p, pr);
    if ('reason' in target) return { reason: target.reason };
    hostTarget = target;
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
      if (!recheck && (o.store.reserve ?? o.store.decide)(pr) !== 'missing') return { reason: 'suppressed' };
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
        if (!recheck && (o.store.reserve ?? o.store.decide)(pr) !== 'missing') return { reason: 'suppressed' };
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
          const shells = parse(readFileSync(new URL('../../graphs/policies/shell-profiles.yaml', import.meta.url), 'utf8'));
          writePs1File(join(staging, name), "$ErrorActionPreference='Stop'\n" +
            `Set-Item -Path 'Env:${shells.powershell_child.bundled_env}' -Value '${posix.dirname(p.prl.pwsh)}'\n` + body);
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
          await guest(prl, target.vm, remaining(), undefined, { retry: prlTransportOptions(p).retry, settle: p.prl.ready_settle }).ready(Math.min(90_000, remaining()));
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
    if (!recheck && o.store.inspect(pr) !== 'missing') return { reason: 'already-recorded' };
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
  };
  const out = await runTarget();
  if (hostTarget && isCarrierIncidentReason(out.reason)) {
    const label = hostTarget.kind === 'prl' ? 'Windows carrier' : 'Windows host';
    recordFailure(`${label} failed (${out.reason})`, {
      kind: 'host', ref: hostTarget.host, by: 'WIN-RECEIPT',
      evidence: JSON.stringify({ pr: pr.number, head: pr.head, kind: hostTarget.kind, reason: out.reason, ...(out.restore ? { restore: out.restore } : {}) }),
    }, o.root, (o.now ?? Date.now)());
  }
  return out;
}

/** The bundle retains the measured head after landing, outside the open-PR snapshot. */
export async function measureWindows(o: Input, items: import('./machine-bundles.js').Item[]) {
  const results: Record<string, 'pass' | 'fail'> = {};
  const now = o.now ?? Date.now;
  const unlock = acquireLock(o.root, now(), undefined, 'win-receipt.lock');
  if (!unlock) throw Error('win-receipt.lock busy');
  try {
    const p = runnerPolicy();
    const journal = runnerJournal(o.root);
    const previous = readRunnerJournal(journal);
    for (const item of items) {
      const pr: PrInfo = { ...item, files: [...item.files], state: 'MERGED', draft: false, base: '', author: '' };
      const prior = o.store.inspect(pr);
      let reason: string;
      if (prior === 'missing') {
        const last = previous.get(pr.number + '/' + pr.head);
        if (last) deliverRunnerHandoff(o.root, last, p);
        if (isJournalSettledOrWaiting(last, now(), p)) continue;
        const outcome = await execute(o, pr, p);
        // Reservations suppressed by another receipt do not spend an attempt, just as in runOnce.
        if (outcome.reason === 'suppressed') continue;
        // Waits spend no attempt, no backoff and never hand off.
        if (outcome.reason === 'vm-busy') break;
        if (outcome.reason === 'x64-wait') continue;
        appendJournalRow(o.root, journal, previous, pr, now(), outcome, p);
        reason = outcome.reason;
      } else reason = prior.replace('receipt-', '');
      if (reason === 'pass' || reason === 'fail') results[item.key] = reason;
    }
    return results;
  } finally { unlock(); }
}

/** Explicit post-land entry: validate the whole request before measuring any PR. */
export async function runMerged(o: Input, prs: PrInfo[]) {
  if (!prs.length || prs.some(pr => !Number.isSafeInteger(pr.number) || pr.number <= 0 || pr.state !== 'MERGED' || pr.crossRepo || !SHA40.test(pr.head))) throw Error('Expected merged same-repository PRs');
  const results = [];
  for (const pr of prs) results.push({ pr: pr.number, head: pr.head, ...await execute(o, pr, runnerPolicy(), true) });
  return results;
}
