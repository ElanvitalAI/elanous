import { bundledGitPolicy } from '../../../platform/default-shell.js';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessPolicy, readinessBlocks, readinessCurrent, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveSsh, sweepReadiness, sweepHostSync, type SshPort } from '../../../kit/host-readiness/live.js';
import { readinessArgv } from '../../../kit/host-readiness/windows.js';
import { decodeProbeOutput } from '../../../kit/win-ps/ps51.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const policy = loadReadinessPolicy();
const now = new Date('2026-12-22T00:00:00Z'), epoch = now.getTime() / 1000;
const fact = (seed: number): HostFact => ({ host: `sim-win-${seed}`, roles: ['review'], tags: ['os:windows'],
  paid: false, paidApproved: false, hq: false, health: 'healthy', state: 'active', priority: 1, ncpu: 4, note: null, source: 'ledger',
  registryHealth: 'ready', registryHealthRevision: 1 });
const answer = (patch: Record<string, string> = {}) => Object.entries({ os: 'Windows', arch: 'AMD64', bun: '1.3.4',
  node: `v${policy.nodeMinMajor}.0.0`, git: 'git version 2.49.0.windows.1', repo: 'C:/Users/sim/source/checkout',
  head_epoch: String(epoch), disk_free_kb: '104857600.00', mem_total_kb: '16777216.00', epoch: String(epoch),
  codex: 'ok', claude: 'ok', agy: 'ok', pty_spawn: 'ok', defender: 'ok', long_paths: 'ok', ...patch }).map(([k, v]) => `${k}=${v}`).join('\r\n');
const psBody = (script: string) => Buffer.from(readinessArgv(script).at(-1)!, 'base64').toString('utf16le');
const isPS = (script: string) => readinessArgv(script)[0] === 'cmd' && psBody(script).includes('Emit os Windows');
async function measure(ctx: SimWorldScenarioContext, patch: Record<string, string> = {}, untagged = false, mutate = false, onboarding = false) {
  const host = { ...fact(ctx.seed), ...(untagged ? { tags: [] } : {}), ...(onboarding ? { registryHealth: 'onboarding' } : {}) };
  let row: ReadinessRow | undefined; const calls: string[] = [];
  const ssh: SshPort = async (_host, script) => {
    calls.push(script);
    // A Windows machine cannot answer a POSIX script. CP949 preamble + invariant numbers + CRLF.
    const bytes = Buffer.concat([Buffer.from('bec8b3e7', 'hex'), Buffer.from('\r\n' + answer(patch))]);
    return { status: isPS(script) && !mutate ? 0 : 1, stdout: isPS(script) && !mutate ? decodeProbeOutput(bytes)! : '',
      stderr: '', startMs: now.getTime(), endMs: now.getTime() };
  };
  const deps = { hosts: [host], policy, done: null, now: () => now, tipEpoch: epoch, ssh,
    writeRows: (rows: readonly { row: ReadinessRow }[]) => { row = rows[0]?.row; return rows.length; } };
  const report = await sweepReadiness(deps);
  return { host: { ...host, readiness: row }, report, calls, deps };
}
const outcome = (ok: boolean, observed: unknown) => ok ? { ok: true as const } : { ok: false as const, reason: 'Windows readiness mismatch', diff: JSON.stringify({ expected: 'contract satisfied', observed }) };
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-WIN-HOST-READINESS-PS51-PROOF', title: 'Windows PS5.1 readiness admits only policy purposes', async run(ctx) {
    const good = await measure(ctx), mutant = await measure(ctx, {}, false, true);
    const r = good.report.results[0]!;
    const blocked = (purpose: string) => readinessBlocks(good.host, purpose, policy, null);
    const sync = sweepHostSync(good.deps, good.host, (_h, script) => ({ status: 0, stdout: isPS(script) ? answer() : '', stderr: '', startMs: now.getTime(), endMs: now.getTime() }));
    const body = psBody(good.calls[0]!);
    const ok = r.outcome === 'ready' && sync.outcome === 'ready' && good.calls.length === 1 && isPS(good.calls[0]!)
      && body.includes('Emit pty_spawn $pty') && body.includes('require("node-pty").spawn("cmd.exe"')
      && body.includes('InvariantCulture') && body.includes(bundledGitPolicy().root) && body.includes(bundledGitPolicy().git_rel) && body.includes('LongPathsEnabled')
      && !!readinessBlocks(good.host, 'review', { ...policy, windows: { ...policy.windows!, purposes: ['mission'] } }, null)
      && ['review', 'mission'].every(p => blocked(p) === null) && ['pregate', 'tsc', 'test-run'].every(p => !!blocked(p))
      && mutant.report.results[0]?.outcome === 'not-ready';
    // Independent injections go through the same shipped sweep, not a second implementation of its decisions.
    const injected = await measure(ctx);
    // Admission cases start with a separately injected ready measurement so the
    // unrelated missing pty_spawn probe cannot mask the purpose guard.
    const admission = await measure(ctx, { pty_spawn: 'ok' });
    const defender = await measure(ctx, { defender: 'scan-enabled' });
    const longPaths = await measure(ctx, { long_paths: 'disabled' });
    const discovery = await measure(ctx, {}, true);
    const onboarding = await measure(ctx, {}, false, false, true);
    const afterReady = { ...onboarding.host, registryHealth: 'ready', registryHealthRevision: 2 };
    const dir = join(ctx.universeRoot, 'win-main-timeout'); mkdirSync(dir, { recursive: true });
    const pidFile = join(dir, 'pid');
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh\nprintf '%s' "$$" > '${pidFile}'\nexec sleep 30\n`, { mode: 0o755 });
    const previousPath = process.env.PATH;
    let timeoutResult: { alive: boolean; outcome: string | undefined; measured: number; writes: number };
    try {
      process.env.PATH = dir + ':' + previousPath;
      let writes = 0;
      const timeoutReport = await sweepReadiness({ hosts: [fact(ctx.seed)], policy: { ...policy, sweep: { ...policy.sweep, probeTimeoutS: 0.3 } },
        done: null, now: () => now, tipEpoch: epoch, ssh: liveSsh, writeRows: () => ++writes });
      const pid = Number(readFileSync(pidFile, 'utf8')); let alive = true;
      try { process.kill(pid, 0); } catch { alive = false; }
      timeoutResult = { alive, outcome: timeoutReport.results[0]?.outcome, measured: timeoutReport.measured, writes };
    } finally { process.env.PATH = previousPath; }
    const required = [...(policy.windows?.required ?? [])].sort();
    const observedRequired = [...new Set(r.checks.filter(c => c.required && required.includes(c.id)).map(c => c.id))].sort();
    const check = (result: typeof r, id: string) => {
      const c = result.checks.find(item => item.id === id);
      return c ? { id: c.id, ok: c.ok, required: c.required, value: c.value } : null;
    };
    const cases = [
      { part: 'C1.1 Windows uses PS5.1', event: good.calls.map(isPS), expect: [true] },
      { part: 'C1.2 key=value contract', event: check(r, 'bun')?.value, expect: '1.3.4' },
      { part: 'C1.3 Windows never receives POSIX', event: good.calls.filter(script => !isPS(script)).length, expect: 0 },
      { part: 'C2.1 configured Windows checks are required', event: observedRequired, expect: required },
      { part: 'C2.2 configured Windows purposes', event: [admission.report.results[0]?.outcome, readinessBlocks(admission.host, 'mission', { ...policy, windows: { ...policy.windows!, purposes: ['mission'] } }, null) === null, readinessBlocks(admission.host, 'review', { ...policy, windows: { ...policy.windows!, purposes: ['mission'] } }, null) !== null], expect: ['ready', true, true] },
      { part: 'C2.3 ready Windows refuses pregate', event: [admission.report.results[0]?.outcome, readinessBlocks(admission.host, 'pregate', { ...policy, windows: { ...policy.windows!, purposes: [...policy.windows!.purposes, 'pregate'] } }, null) !== null], expect: ['ready', true] },
      { part: 'C2.4 ready Windows refuses tsc', event: [admission.report.results[0]?.outcome, readinessBlocks(admission.host, 'tsc', { ...policy, windows: { ...policy.windows!, purposes: [...policy.windows!.purposes, 'tsc'] } }, null) !== null], expect: ['ready', true] },
      { part: 'C3.1 Defender scan is a named failure', event: check(defender.report.results[0]!, 'defender'), expect: { id: 'defender', ok: false, required: true, value: 'scan-enabled' } },
      { part: 'C3.2 disabled long paths is a named failure', event: check(longPaths.report.results[0]!, 'long_paths'), expect: { id: 'long_paths', ok: false, required: true, value: 'disabled' } },
      { part: 'E3.1 untagged Windows retries PS5.1', event: discovery.calls.map(isPS), expect: [false, true] },
      { part: 'E3.2 discovered Windows needs a tag', event: check(discovery.report.results[0]!, 'platform'), expect: { id: 'platform', ok: false, required: true, value: 'Add os:windows tag and remeasure' } },
      { part: 'E3.3 admission requires the tag', event: [readinessBlocks(discovery.host, 'mission', policy, null) !== null, readinessBlocks(admission.host, 'mission', policy, null) === null], expect: [true, true] },
      { part: 'E4.1 transition invalidates earlier measurement', event: [readinessCurrent(onboarding.host) !== undefined, readinessCurrent(afterReady) === undefined], expect: [true, true] },
      { part: 'E5.1 timed-out Windows probe is killed', event: timeoutResult.alive, expect: false },
      { part: 'E5.2 timeout is transport failure without a verdict', event: { outcome: timeoutResult.outcome, measured: timeoutResult.measured, writes: timeoutResult.writes }, expect: { outcome: 'unreachable', measured: 0, writes: 0 } },
      { part: 'U1.1 injected Windows uses PS5.1', event: injected.calls.map(isPS), expect: [true] },
      { part: 'U1.2 injected answer uses key=value contract', event: check(injected.report.results[0]!, 'bun')?.value, expect: '1.3.4' },
      { part: 'U1.3 injected Windows never receives POSIX', event: injected.calls.filter(script => !isPS(script)).length, expect: 0 },
    ];
    const failures = cases.flatMap(({ part, event, expect }) => JSON.stringify(event) === JSON.stringify(expect) ? [] :
      [`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(event)}`]);
    // Preserve the original end-to-end assertion; in particular do not conceal the current pty_spawn gap.
    if (!ok) failures.push(`baseline Windows readiness: expected ready and configured admission, observed ${JSON.stringify({ outcome: r.outcome, failed: r.failed, sync: sync.outcome })}`);
    ctx.recorder.event('windows-readiness', { outcome: r.outcome, failed: r.failed, mutation: mutant.report.results[0]?.outcome });
    return failures.length ? { ok: false as const, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true as const };
  } },
  { id: 'WIN-READINESS-HAZARDS', title: 'L2: Windows Defender, long paths and stale checkout refuse admission', async run(ctx) {
    const healthy = await measure(ctx);
    const badPty = await measure(ctx, { pty_spawn: 'failed' });
    const bad = await measure(ctx, { defender: 'scan-enabled', long_paths: 'disabled', head_epoch: String(epoch - (policy.maxRepoLagH + 1) * 3600) });
    const failed = bad.report.results[0]!.failed;
    ctx.recorder.event('windows-hazards', { failed });
    return outcome(healthy.report.results[0]?.outcome === 'ready' && badPty.report.results[0]?.failed.includes('pty_spawn') === true && ['defender', 'long_paths', 'repo_fresh'].every(id => failed.includes(id))
      && !!readinessBlocks(bad.host, 'review', policy, null), { healthy: healthy.report.results[0]?.outcome, failed });
  } },
  { id: 'WIN-READINESS-TAG-TRANSITION', title: 'L2: untagged discovery and onboarding invalidate admission until fresh tagged probe', async run(ctx) {
    const old = await measure(ctx, {}, true), tagged = await measure(ctx);
    const changed = { ...tagged.host, registryHealthRevision: 2, registryHealthAt: now.toISOString() };
    const renewed = await sweepReadiness({ ...tagged.deps, hosts: [changed], now: () => new Date(now.getTime() + 1),
      writeRows: rows => { Object.assign(changed, { readiness: rows[0]?.row }); return rows.length; } });
    ctx.recorder.event('windows-tag-transition', { discovered: old.report.results[0]?.failed, renewed: renewed.written });
    return outcome(old.calls.length === 2 && !isPS(old.calls[0]!) && isPS(old.calls[1]!)
      && old.report.results[0]?.failed.includes('platform') === true && old.report.results[0]?.outcome === 'not-ready'
      && !!readinessBlocks(old.host, 'mission', policy, null) && tagged.report.results[0]?.outcome === 'ready'
      && !!readinessBlocks({ ...tagged.host, registryHealth: 'onboarding' }, 'review', policy, null)
      && !!readinessBlocks({ ...tagged.host, registryHealthRevision: 2 }, 'review', policy, null)
      && renewed.written === 1 && readinessBlocks(changed, 'mission', policy, null) === null, { old: old.report.results[0], renewed });
  } },
  { id: 'WIN-READINESS-TRANSPORT-TIMEOUT', title: 'L2: PS probe process exceeding deadline is killed without writing a verdict', async run(ctx) {
    if (process.platform === 'win32') return { ok: false, reason: 'This transport fixture needs a POSIX test runner', diff: 'expected POSIX runner; observed win32' };
    const dir = join(ctx.universeRoot, 'ssh-fixture'); mkdirSync(dir, { recursive: true });
    const pidFile = join(dir, 'pid'), commandFile = join(dir, 'command');
    // Real child, real liveSsh deadline/terminateTree. No network and no global module mocks.
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh\nprintf '%s' "$$" > '${pidFile}'\nprintf '%s' "$*" > '${commandFile}'\nexec sleep 30\n`, { mode: 0o755 });
    const bytesFile = join(dir, 'answer');
    writeFileSync(bytesFile, Buffer.concat([Buffer.from('bec8b3e7', 'hex'), Buffer.from('\r\n' + answer({ epoch: String(Math.floor(Date.now() / 1000)) }))]));
    const hanging = readFileSync(join(dir, 'ssh'), 'utf8');
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh\ncat '${bytesFile}'\n`, { mode: 0o755 });
    const previous = process.env.PATH; process.env.PATH = dir + ':' + previous;
    try {
      const decoded = await sweepReadiness({ hosts: [fact(ctx.seed)], policy, done: null, now: () => now, tipEpoch: epoch,
        ssh: liveSsh, writeRows: rows => rows.length });
      writeFileSync(join(dir, 'ssh'), hanging, { mode: 0o755 });
      let writes = 0;
      const report = await sweepReadiness({ hosts: [fact(ctx.seed)], policy: { ...policy, sweep: { ...policy.sweep, probeTimeoutS: 0.3 } },
        done: null, now: () => now, tipEpoch: epoch, ssh: liveSsh, writeRows: () => ++writes });
      const pid = Number(readFileSync(pidFile, 'utf8')); let alive = true;
      try { process.kill(pid, 0); } catch { alive = false; }
      const command = readFileSync(commandFile, 'utf8');
      ctx.recorder.event('windows-probe-timeout', { alive, writes, outcome: report.results[0]?.outcome });
      return outcome(decoded.results[0]?.outcome === 'ready' && !alive && writes === 0 && report.measured === 0 && report.results[0]?.outcome === 'unreachable'
        && command.includes('powershell.exe -NoProfile -NonInteractive'), { alive, writes, report, command });
    } finally { process.env.PATH = previous; }
  } },
];
