import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyOutOfTrainState, outOfTrainTick, type OutOfTrainDoors, type OutOfTrainPolicy } from '../../../kit/out-of-train-merge/index.js';
import { runNetworkPreflight } from '../../../cli/network-preflight.js';
import { readFileSync } from 'node:fs';
import { parseOutOfTrainPolicy } from '../../../kit/out-of-train-merge/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { createObligationBody, liveObligationDeps } from '../../../loop-agent/v3/obligation-kind.js';
import { OUT_OF_TRAIN_POLICY_PATH } from '../../../loop-agent/v3/out-of-train-merge-door.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import type { SimWorldScenario } from '../types.js';

const policy: OutOfTrainPolicy = { version: 1, cell: 'TEST', carrier: 'admin', ref: 'main', lookbackMin: 180, graceMin: 10, alertTo: 'TEST', recheck: 'pregate-light', maxActsPerTick: 5, seenMax: 100, exemptSubjectPrefixes: [] };
const minute = 60_000;
const sha = 'a'.repeat(40);
function world(subject: string) {
  let state = emptyOutOfTrainState(); let ledger = ''; let attempts = 0; const mail = new Set<string>();
  const doors: OutOfTrainDoors = {
    git: args => ({ ok: true, lines: args[0] === 'rev-parse' ? [sha] : [`${sha}\t1\t${subject}`] }),
    readLedger: () => ({ ok: true, text: ledger }), readTrain: () => ({ ok: true, text: '' }),
    readState: () => state, writeState: next => { state = next; return null; },
    alert: key => { if (mail.has(key)) return 'dup'; mail.add(key); return 'sent'; },
    recheck: () => ++attempts === 1 ? { ok: false, why: 'temporary' } : { ok: true, job: 'job' },
  };
  return { doors, mail, setLedger: (s: string) => { ledger = s; }, attempts: () => attempts };
}
const scenes: SimWorldScenario[] = [
  { id: 'regate-failure-recovery', title: 'Retry a failed re-gate without repeating its alert', async run() {
    const w = world('change (#9)'); outOfTrainTick(policy, w.doors, 0);
    const first = outOfTrainTick(policy, w.doors, 11 * minute);
    const second = outOfTrainTick(policy, w.doors, 12 * minute);
    return first.acts[0]?.alert === 'sent' && !first.acts[0]?.done && second.acts[0]?.alert === 'dup' && second.acts[0]?.done && w.attempts() === 2 && w.mail.size === 1
      ? { ok: true } : { ok: false, diff: `expected retry and one alert; first=${JSON.stringify(first.acts)} second=${JSON.stringify(second.acts)} attempts=${w.attempts()} alerts=${w.mail.size}` };
  } },
  { id: 'corrupt-ledger-hold', title: 'Hold a verdict while a landing row is corrupt', async run() {
    const w = world('change (#9)'); w.setLedger('{broken\n');
    outOfTrainTick(policy, w.doors, 0); const held = outOfTrainTick(policy, w.doors, 11 * minute);
    w.setLedger(JSON.stringify({ mode: 'live', event: 'landed', pr: 9 }) + '\n');
    const recovered = outOfTrainTick(policy, w.doors, 12 * minute);
    return held.classes === null && held.acts.length === 0 && w.mail.size === 0 && recovered.classes?.inTrain.length === 1
      ? { ok: true } : { ok: false, diff: `expected hold then in-train without alerts; held=${JSON.stringify(held)} recovered=${JSON.stringify(recovered)} alerts=${w.mail.size}` };
  } },
  { id: 'carrier-runtime-wiring', title: 'Carrier tick detects and alerts the SHA', async run(ctx) {
    const parsed = parseOutOfTrainPolicy(readFileSync(OUT_OF_TRAIN_POLICY_PATH, 'utf8')).policy;
    if (!parsed) return { ok: false, diff: 'expected a valid carrier policy' };
    const root = ctx.universeRoot, repo = join(root, 'repo'), stateRoot = join(root, 'state'), ledger = join(stateRoot, 'land-graph');
    mkdirSync(repo, { recursive: true }); mkdirSync(ledger, { recursive: true });
    // ps1-encoding: not-ps1 fixture JSONL ledgers
    writeFileSync(join(ledger, 'ledger.jsonl'), ''); writeFileSync(join(ledger, 'train.jsonl'), '');
    const git = (args: string[]) => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim' } }); if (r.status !== 0) throw new Error(`git failed: ${r.stderr}`); return r.stdout.trim(); };
    git(['init', '-q', '-b', 'main']);
    // ps1-encoding: not-ps1 fixture git file f
    const commit = (content: string) => { writeFileSync(join(repo, 'f'), content); git(['add', '.']); git(['commit', '-q', '-m', content]); git(['update-ref', 'refs/remotes/origin/main', 'HEAD']); return git(['rev-parse', 'HEAD']); };
    commit('base'); const card = loadCard(parsed.carrier); mkdirSync(agentHome(stateRoot, card.id), { recursive: true });
    const mail: string[] = []; const post = (key: string) => { if (mail.includes(key)) return null; mail.push(key); return mail.length; };
    const previous = process.env.ELANOUS_REPO; process.env.ELANOUS_REPO = repo;
    try {
      const body = createObligationBody({ stateRoot, card }, { ...liveObligationDeps({ stateRoot, card }), post });
      const ports = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post, beat: () => {} };
      const now = Date.now(); const tick = async (n: number) => supervisorTick(card, body, ports, new Date(now + n * minute));
      await tick(0); const pushed = commit('direct push'); await tick(1); await tick(parsed.graceMin + 2);
      return mail.includes(`out-of-train:${pushed}`) ? { ok: true } : { ok: false, diff: `expected carrier alert for ${pushed}; got ${JSON.stringify(mail.filter(k => k.startsWith('out-of-train:')))}` };
    } finally { if (previous === undefined) delete process.env.ELANOUS_REPO; else process.env.ELANOUS_REPO = previous; }
  } },
  { id: 'old-dated-direct-push', title: 'Detect an old commit newly pushed to main', async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (args: string[], env: Record<string, string> = {}) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim', ...env } });
      if (r.status !== 0) throw new Error(`git failed: ${r.stderr}`); return r.stdout.trim();
    };
    // ps1-encoding: not-ps1 fixture git file f
    git(['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'f'), 'base'); git(['add', '.']); git(['commit', '-q', '-m', 'base']);
    const now = Date.now(); let state = emptyOutOfTrainState(); const alerts: string[] = [];
    const doors: OutOfTrainDoors = { git: args => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); return r.status === 0 ? { ok: true, lines: r.stdout.trim().split('\n').filter(Boolean) } : { ok: false, why: 'git failed' }; },
      readLedger: () => ({ ok: true, text: '' }), readTrain: () => ({ ok: true, text: '' }), readState: () => state, writeState: s => { state = s; return null; },
      alert: key => { alerts.push(key); return 'sent'; }, recheck: () => ({ ok: true, job: 'job' }) };
    outOfTrainTick(policy, doors, now);
    // ps1-encoding: not-ps1 fixture git file f
    writeFileSync(join(repo, 'f'), 'old'); git(['add', '.']); const date = `@${Math.floor((now - 4 * 60 * minute) / 1000)} +0000`;
    git(['commit', '-q', '-m', 'direct push'], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }); const pushed = git(['rev-parse', 'HEAD']);
    outOfTrainTick(policy, doors, now + minute); const tick = outOfTrainTick(policy, doors, now + 12 * minute);
    return alerts.includes(`out-of-train:${pushed}`) ? { ok: true } : { ok: false, diff: `expected alert for newly pushed old commit ${pushed}; got ${JSON.stringify(alerts)} and ${JSON.stringify(tick.facts)}` };
  } },
  { id: 'NETWORK-PREFLIGHT-CHECK-KO-WINHTTP', title: 'Korean direct WinHTTP is not a proxy', async run(ctx) {
    const calls: string[] = [];
    const report = await runNetworkPreflight({ platform: 'win32', env: {}, fetchImpl: async () => ({ status: 200 }), run: (cmd, args) => { calls.push(cmd); if (cmd === 'netsh') return '직접 액세스(프록시 서버 없음).'; if (args.includes('WinHttpSettings')) return 'WinHttpSettings    REG_BINARY    1800000000000000010000000000000000000000'; return null; } });
    if (report.proxy.winhttp !== null || report.proxy.detected) return { ok: false, diff: `expected no proxy for Korean direct access; got ${JSON.stringify(report.proxy)} calls=${calls.join(',')}` };
    mkdirSync(ctx.universeRoot, { recursive: true });
    const reportPath = join(ctx.universeRoot, 'network-preflight.json');
    rmSync(reportPath, { force: true });
    const wrapper = join(ctx.universeRoot, 'preflight-fixture.ps1');
    writePs1File(wrapper, `$ErrorActionPreference = 'Stop'
function global:Get-ItemProperty { param($Path, $Name) if ($Name -eq 'WinHttpSettings') { return @{ WinHttpSettings = [byte[]](24,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,0) } } return @{} }
function global:netsh { return '직접 액세스(프록시 서버 없음).' }
[System.Net.WebRequest]::DefaultWebProxy = [System.Net.WebProxy]::new(('http://' + [System.Net.IPAddress]::Loopback.ToString() + ':9'))
& $env:S58_SCRIPT -OutDir $env:S58_OUT | Out-Null
`);
    const env: Record<string, string | undefined> = { ...process.env, S58_SCRIPT: join(process.cwd(), 'scripts/network-preflight.ps1'), S58_OUT: ctx.universeRoot };
    for (const key of Object.keys(env)) if (['https_proxy', 'http_proxy', 'all_proxy', 'no_proxy'].includes(key.toLowerCase())) delete env[key];
    const ps = spawnSync('pwsh', ['-NoProfile', '-File', wrapper], { env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 20_000 });
    if (ps.error || ps.status !== 0) {
      return { ok: false, diff: `PowerShell preflight failed; status=${ps.status} signal=${ps.signal ?? 'none'} error=${ps.error?.message ?? 'none'}` };
    }
    let proxy: { winhttp: string | null; detected: boolean };
    try { proxy = JSON.parse(readFileSync(reportPath, 'utf8').replace(/^\uFEFF/, '')).proxy; }
    catch { return { ok: false, diff: `expected a PowerShell report; process status ${ps.status}` }; }
    return proxy.winhttp === null && !proxy.detected ? { ok: true } : { ok: false, diff: `expected PowerShell direct access without proxy; got ${JSON.stringify(proxy)}` };
  } },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [...scenes, { id: 'S58-006-SCENES', title: 'All repaired finding scenes', async run(ctx) {
  for (const scene of scenes) { const outcome = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) }); if (!outcome.ok) return { ok: false, diff: `${scene.id}: ${outcome.diff}` }; }
  return { ok: true };
} }];
