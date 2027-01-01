// FAIL-STRUCT-4043B97E2B86C4649DFD-814 — Restore granted B-SHARD data_disk capability on fixed hosts and remeasure via HEAL.
// Drives sweepStep, healTick, liveApply, probeScript, capabilityView, handoffGaps, promoteRepeatFailures, and verifyHostReady
// against fake devices and sandboxed host directories in ctx.universeRoot.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { healTick } from '../../../guardian/heal-loop.js';
import { verifyHostReady } from '../../../kit/failure-inbox/close-evidence.js';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessPolicyPath } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { checkout, exe, REPO, scenePolicy, searchDirs, TOOLS, which } from './host-readiness-sandbox.js';

interface FakeDiskHost {
  readonly host: string;
  readonly home: string;
  readonly dataMount: string;
  readonly stubs: string;
  readonly bin: string;
}

function makeFixedShardHost(
  root: string,
  name: string,
  opts: { fleetWorkOnRoot?: boolean; staleFile?: boolean; dataFull?: boolean; writeDuringCopy?: boolean } = {},
): FakeDiskHost {
  mkdirSync(root, { recursive: true });
  const base = join(realpathSync(root), name);
  const home = join(base, 'home');
  const dataMount = join(base, 'data');
  const stubs = join(base, 'stubs');
  const bin = join(base, 'bin');
  mkdirSync(home, { recursive: true });
  mkdirSync(dataMount, { recursive: true });
  mkdirSync(stubs, { recursive: true });
  mkdirSync(bin, { recursive: true });

  // Build sandbox PATH: real POSIX tools + node + bun, with df and tailscale stubbed in stubs.
  for (const tool of TOOLS) {
    if (tool === 'df') continue;
    const found = which(tool, tool === 'git' ? ['/usr/bin', '/bin', ...searchDirs()] : searchDirs());
    if (found) symlinkSync(found, join(bin, tool));
  }
  const nodeBin = which('node', searchDirs());
  if (!nodeBin) throw new Error('node binary missing in test environment');
  symlinkSync(nodeBin, join(bin, 'node'));
  symlinkSync(process.execPath, join(bin, 'bun'));
  exe(join(stubs, 'tailscale'), 'exit 0');
  exe(join(stubs, 'df'), [
    'target=""',
    'for a in "$@"; do target="$a"; done',
    'if [ -z "$target" ]; then exit 1; fi',
    'if [ -d "$target" ]; then',
    '  real=$(cd "$target" 2>/dev/null && pwd -P) || exit 1',
    'elif [ -e "$target" ]; then',
    '  real=$(cd "$(dirname "$target")" 2>/dev/null && printf \'%s/%s\\n\' "$(pwd -P)" "$(basename "$target")") || exit 1',
    'else',
    '  exit 1',
    'fi',
    'case "$real" in',
    `  "${dataMount}"|"${dataMount}"/*)`,
    `    printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/nvme1n1 209715200 1048576 ${opts.dataFull ? 0 : 208666624} 1%% %s\\n' "${dataMount}"`,
    '    ;;',
    '  /*)',
    '    printf \'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/nvme0n1 209715200 1048576 208666624 1%% /\\n\'',
    '    ;;',
    '  *)',
    '    exit 1',
    '    ;;',
    'esac',
  ].join('\n'));

  // Another program of the server writes a file through the usual path while the copy runs.
  if (opts.writeDuringCopy) exe(join(stubs, 'cp'), `if [ "$1" = -a ]; then echo new > "$HOME/fleet-work/written-during-copy.txt"; fi\nexec "${bin}/cp" "$@"`);

  const co = checkout(home, 'source/elanous-agent');
  for (const [k, v] of [['user.name', 'aws11-worker'], ['user.email', 'worker@example.invalid']]) {
    spawnSync('git', ['-C', co, 'config', k!, v!]);
  }
  spawnSync('git', ['-C', co, 'commit', '--allow-empty', '-qm', 'init']);
  symlinkSync(join(REPO, 'node_modules'), join(co, 'node_modules'));
  for (const f of loadReadinessPolicy().gateRuntimeFiles) {
    const abs = join(home, f);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, '');
  }

  if (opts.fleetWorkOnRoot) {
    const fw = join(home, 'fleet-work');
    mkdirSync(fw, { recursive: true });
    if (opts.staleFile) writeFileSync(join(fw, 'shard-marker.txt'), 'keep');
  }

  return { host: name, home, dataMount, stubs, bin };
}

function makeSandboxSsh(hosts: Record<string, FakeDiskHost>, onProbe: () => void, onFail?: (info: string) => void): SshPort {
  return (host, script, timeoutMs) => new Promise(res => {
    const startMs = Date.now();
    const m = hosts[host];
    if (!m) {
      res({ status: 255, stdout: '', stderr: `ssh: unknown host ${host}`, startMs, endMs: Date.now() });
      return;
    }
    const isProbe = script.includes('echo "epoch=$(date +%s)"');
    if (isProbe) onProbe();
    // Remote SSH probes run without caller TMPDIR; only mirror/pty/tailnet transport bits are synthetic.
    const mirror = `gate_mirror=ok\ngate_mirror_main=${'a'.repeat(40)}\ngate_mirror_main_epoch=100\ngate_mirror_now=101\n`;
    let stdout = isProbe ? 'tailnet_name=ok\nremote_peer=ok\n' : '';
    let stderr = '';
    const env: NodeJS.ProcessEnv = {
      HOME: m.home,
      PATH: `${m.stubs}:${m.bin}`,
      NODE_ENV: 'test',
    };
    const child = spawn('bash', ['-c', script], { cwd: m.home, env });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (b: Buffer) => { stdout += String(b); });
    child.stderr.on('data', (b: Buffer) => { stderr += String(b); });
    child.on('close', (code: number | null) => {
      clearTimeout(timer);
      // The sandbox has no mirror of its own: the answer about it is given after the probe's own lines, as in host-readiness-sandbox.ts.
      if (isProbe) stdout += `${mirror}pty_spawn=ok\n`;
      if (code !== 0 && !isProbe && onFail) onFail(`rc=${code} err=${stderr} out=${stdout} mount=${m.dataMount}`);
      res({ status: code, stdout, stderr, startMs, endMs: Date.now() });
    });
  });
}

function registerFixedShardHost(ledger: string, host: string, at: string) {
  recordWorldEvents([{
    event: 'world-actor',
    at,
    by: 'SIM',
    actor: {
      id: `host:${host}`,
      kind: 'host',
      host,
      registered: true,
      mode: 'owner',
      meta: {
        roles: ['test-shard'],
        tags: ['billing:fixed', 'role:test-shard'],
        paid: true,
        paidApproved: true,
        preemptible: false,
        registryHealth: 'ready',
        health: 'healthy',
        state: 'active',
        priority: 0,
      },
    },
  }], ledger);
}

const factsOf = (ledger: string, now: Date): readonly HostFact[] =>
  resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now).actors, ledger: null, policy: null, now }).hosts;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-4043B97E2B86C4649DFD-814',
    title: 'Restore granted B-SHARD data_disk capability on fixed hosts and remeasure via HEAL',
    async run(ctx) {
      try {
        const now = new Date();
        const tipEpoch = Math.floor(now.getTime() / 1000);
        const policyText = readFileSync(readinessPolicyPath(), 'utf8');
        const contract = loadReadinessContract();
        const gapLine = 'Capability gap aws11/B-SHARD: restore granted abilities and remeasure.';
        let probes = 0;

        // E1: Repair disabled makes the same repeated-failure scene RED.
        const disabledRoot = join(ctx.universeRoot, 'repair-disabled');
        const disabledLedger = resourceLedgerPath(disabledRoot);
        const disabledHost = makeFixedShardHost(join(disabledRoot, 'machines'), 'aws11');
        const baseDisabled = scenePolicy(policyText, { home: disabledHost.home, stubs: disabledHost.stubs, prefix: disabledHost.bin });
        const disabledPolicy = {
          ...baseDisabled,
          sweep: { ...baseDisabled.sweep, pathPrefix: `${disabledHost.stubs}:${disabledHost.bin}` },
          dataMount: disabledHost.dataMount,
        };
        registerFixedShardHost(disabledLedger, 'aws11', now.toISOString());
        const disabledSsh = makeSandboxSsh({ aws11: disabledHost }, () => { probes++; });

        for (let i = 0; i < 3; i++) {
          await sweepStep(disabledRoot, {
            role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
            hosts: factsOf(disabledLedger, now),
            policy: disabledPolicy,
            done: null,
            tipEpoch,
            now: () => new Date(now.getTime() + i * 1000),
            tabRoots: { root: disabledRoot, seatRoot: disabledRoot },
            ssh: disabledSsh,
            writeRows: rows => liveWriteRows(rows, disabledLedger, new Date(now.getTime() + i * 1000)),
          });
        }
        const disabledTick = await healTick(disabledRoot, {
          role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          policy: disabledPolicy,
          done: null,
          hosts: factsOf(disabledLedger, now),
          tipEpoch,
          now: () => new Date(now.getTime() + 4000),
          ssh: disabledSsh,
          writeRows: rows => liveWriteRows(rows, disabledLedger, new Date(now.getTime() + 4000)),
        }, () => factsOf(disabledLedger, now));
        const disabledRow = failures(disabledRoot).find(r => r.line === gapLine);
        const disabledCells: string[] = [];
        const disabledPromoted = promoteRepeatFailures(disabledRoot, now.getTime() + 5000, (_version, cell) => {
          disabledCells.push(cell.id);
        });
        assert.equal(disabledTick.resolved, 0, 'repair disabled must leave capability gap open');
        assert.equal(disabledRow?.closed, undefined);
        // FAIL-STRUCT-4B54396207C5F3197262-1136: handoffGaps records capability gaps in observe mode (counted once, not promoted).
        assert.equal(disabledRow?.count, 1);
        assert.equal(disabledPromoted.length, 0);
        assert.equal(disabledCells.length, 0);
        assert.ok(!capabilityView(factsOf(disabledLedger, now)[0]!, now.getTime(), contract).bundles.includes('B-SHARD'));
        ctx.recorder.event('e1-repair-disabled', {
          resolved: disabledTick.resolved,
          count: disabledRow?.count,
          promoted: disabledPromoted,
        });

        // U1 + C1: Fixed host missing ~/fleet-work AND fixed host with ~/fleet-work on root disk.
        const fixedRoot = join(ctx.universeRoot, 'fixed');
        const fixedLedger = resourceLedgerPath(fixedRoot);
        const aws11 = makeFixedShardHost(join(fixedRoot, 'machines'), 'aws11');
        const aws11RootDir = makeFixedShardHost(join(fixedRoot, 'machines'), 'aws11-root', {
          fleetWorkOnRoot: true,
          staleFile: true,
        });
        const basePolicy = scenePolicy(policyText, { home: aws11.home, stubs: aws11.stubs, prefix: aws11.bin });
        const fixedPolicy = {
          ...basePolicy,
          sweep: { ...basePolicy.sweep, pathPrefix: `${aws11.stubs}:${aws11.bin}` },
          dataMount: aws11.dataMount,
        };
        registerFixedShardHost(fixedLedger, 'aws11', now.toISOString());
        const repairFailures: string[] = [];
        const fixedSsh = makeSandboxSsh({ aws11, 'aws11-root': aws11RootDir }, () => { probes++; }, msg => repairFailures.push(msg));

        // Periodic sweep observes the data_disk gap and hands it off to HEAL.
        await sweepStep(fixedRoot, {
          role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          hosts: factsOf(fixedLedger, now),
          policy: fixedPolicy,
          done: null,
          tipEpoch,
          now: () => now,
          tabRoots: { root: fixedRoot, seatRoot: fixedRoot },
          ssh: fixedSsh,
          apply: liveApply(fixedPolicy, fixedSsh),
          writeRows: rows => liveWriteRows(rows, fixedLedger, now),
        });
        const openBeforeHeal = failures(fixedRoot).find(r => r.line === gapLine);
        assert.ok(openBeforeHeal, 'expected handoffGaps to record aws11/B-SHARD gap');
        assert.equal(openBeforeHeal.ref, 'fleet-capacity');
        assert.equal(openBeforeHeal.by, 'HEAL');
        assert.equal(JSON.parse(openBeforeHeal.evidence ?? '{}').missing?.join(','), 'data_disk');
        assert.ok(!capabilityView(factsOf(fixedLedger, now)[0]!, now.getTime(), contract).bundles.includes('B-SHARD'));

        // HEAL diagnoses the capability gap, restores ~/fleet-work -> /data/fleet-work, remeasures, and closes the incident.
        const healAt = new Date(now.getTime() + 60_000);
        const tick = await healTick(fixedRoot, {
          role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          policy: fixedPolicy,
          done: null,
          hosts: factsOf(fixedLedger, healAt),
          tipEpoch,
          now: () => healAt,
          ssh: fixedSsh,
          apply: liveApply(fixedPolicy, fixedSsh),
          writeRows: rows => liveWriteRows(rows, fixedLedger, healAt),
        }, () => factsOf(fixedLedger, healAt));

        assert.equal(tick.processed, 1);
        assert.equal(tick.resolved, 1, `healTick failed: ${readFileSync(join(fixedRoot, 'loop-agents/heal/heal-actions.jsonl'), 'utf8')} repairErr=${repairFailures.join(' | ')}`);
        const closedRow = failures(fixedRoot).find(r => r.id === openBeforeHeal.id)!;
        assert.equal(closedRow.status, 'closed');
        assert.equal(closedRow.owner, 'HEAL');
        assert.equal(closedRow.closureSource, 'automatic');
        assert.ok(closedRow.proof?.startsWith('host ready aws11/B-SHARD measured '), `unexpected proof: ${closedRow.proof}`);
        verifyHostReady(closedRow, closedRow.proof!, fixedRoot, healAt.getTime());

        // Verify symlink creation on disk and restored capability in the world ledger.
        const linkPath = join(aws11.home, 'fleet-work');
        assert.ok(lstatSync(linkPath).isSymbolicLink());
        assert.equal(readlinkSync(linkPath), join(aws11.dataMount, 'fleet-work'));
        const aws11Fact = factsOf(fixedLedger, healAt).find(h => h.host === 'aws11')!;
        const viewAfterHeal = capabilityView(aws11Fact, healAt.getTime(), contract);
        assert.ok(viewAfterHeal.capabilities.includes('data_disk'));
        assert.ok(viewAfterHeal.bundles.includes('B-SHARD'));

        // Non-recurrence regression: subsequent readiness sweeps produce 0 new gaps and keep B-SHARD active.
        const later = new Date(healAt.getTime() + 60_000);
        await sweepStep(fixedRoot, {
          role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          hosts: factsOf(fixedLedger, later),
          policy: fixedPolicy,
          done: null,
          tipEpoch,
          now: () => later,
          tabRoots: { root: fixedRoot, seatRoot: fixedRoot },
          ssh: fixedSsh,
          apply: liveApply(fixedPolicy, fixedSsh),
          writeRows: rows => liveWriteRows(rows, fixedLedger, later),
        });
        const followUpReport = JSON.parse(readFileSync(join(fixedRoot, 'host-readiness', 'last.json'), 'utf8')) as {
          results: { host: string; capabilityGaps?: { after: unknown[] } }[];
        };
        assert.equal(followUpReport.results.find(r => r.host === 'aws11')?.capabilityGaps?.after.length, 0);
        assert.equal(failures(fixedRoot).filter(r => r.closed === undefined && r.line === gapLine).length, 0);

        // Also verify migration when ~/fleet-work already exists as an ordinary directory on the root disk.
        const rootDirPolicy = {
          ...fixedPolicy,
          sweep: { ...fixedPolicy.sweep, pathPrefix: `${aws11RootDir.stubs}:${aws11RootDir.bin}` },
          dataMount: aws11RootDir.dataMount,
        };
        registerFixedShardHost(fixedLedger, 'aws11-root', later.toISOString());
        const applyRootDir = liveApply(rootDirPolicy, fixedSsh);
        assert.equal(await applyRootDir('data-disk', factsOf(fixedLedger, later).find(h => h.host === 'aws11-root')!, ['data_disk']), true);
        await sweepStep(fixedRoot, {
          role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
          hosts: factsOf(fixedLedger, later).filter(h => h.host === 'aws11-root'),
          policy: rootDirPolicy,
          done: null,
          tipEpoch,
          now: () => later,
          tabRoots: { root: fixedRoot, seatRoot: fixedRoot },
          ssh: fixedSsh,
          apply: applyRootDir,
          writeRows: rows => liveWriteRows(rows, fixedLedger, later),
        });
        assert.ok(lstatSync(join(aws11RootDir.home, 'fleet-work')).isSymbolicLink());
        assert.equal(readFileSync(join(aws11RootDir.dataMount, 'fleet-work', 'shard-marker.txt'), 'utf8'), 'keep');
        assert.ok(capabilityView(factsOf(fixedLedger, later).find(h => h.host === 'aws11-root')!,
          later.getTime(), contract).bundles.includes('B-SHARD'));

        // Collision guard: if ~/fleet-work and /data/fleet-work have a conflicting path, neither side is overwritten or deleted.
        const aws11Conflict = makeFixedShardHost(join(fixedRoot, 'machines'), 'aws11-conflict', { fleetWorkOnRoot: true });
        writeFileSync(join(aws11Conflict.home, 'fleet-work', 'shared.txt'), 'root-version');
        writeFileSync(join(aws11Conflict.home, 'fleet-work', 'only-root.txt'), 'only-root');
        mkdirSync(join(aws11Conflict.dataMount, 'fleet-work'), { recursive: true });
        writeFileSync(join(aws11Conflict.dataMount, 'fleet-work', 'shared.txt'), 'data-version');
        const conflictPolicy = {
          ...fixedPolicy,
          sweep: { ...fixedPolicy.sweep, pathPrefix: `${aws11Conflict.stubs}:${aws11Conflict.bin}` },
          dataMount: aws11Conflict.dataMount,
        };
        registerFixedShardHost(fixedLedger, 'aws11-conflict', later.toISOString());
        const conflictSsh = makeSandboxSsh({ 'aws11-conflict': aws11Conflict }, () => { probes++; });
        const applyConflict = liveApply(conflictPolicy, conflictSsh);
        assert.equal(await applyConflict('data-disk', factsOf(fixedLedger, later).find(h => h.host === 'aws11-conflict')!, ['data_disk']), false);
        assert.equal(lstatSync(join(aws11Conflict.home, 'fleet-work')).isSymbolicLink(), false);
        assert.equal(lstatSync(join(aws11Conflict.home, 'fleet-work')).isDirectory(), true);
        assert.equal(readFileSync(join(aws11Conflict.home, 'fleet-work', 'shared.txt'), 'utf8'), 'root-version');
        assert.equal(readFileSync(join(aws11Conflict.home, 'fleet-work', 'only-root.txt'), 'utf8'), 'only-root');
        assert.equal(readFileSync(join(aws11Conflict.dataMount, 'fleet-work', 'shared.txt'), 'utf8'), 'data-version');

        // A file written during the copy is kept beside the old ones.
        const writing = makeFixedShardHost(join(fixedRoot, 'machines'), 'aws11-writing', { fleetWorkOnRoot: true, staleFile: true, writeDuringCopy: true });
        // A full data disk: nothing moves, and the sweep says which folder waits.
        const full = makeFixedShardHost(join(fixedRoot, 'machines'), 'aws11-full', { fleetWorkOnRoot: true, staleFile: true, dataFull: true });
        for (const m of [writing, full]) {
          registerFixedShardHost(fixedLedger, m.host, later.toISOString());
          const ssh = makeSandboxSsh({ [m.host]: m }, () => { probes++; });
          const p = { ...fixedPolicy, sweep: { ...fixedPolicy.sweep, pathPrefix: `${m.stubs}:${m.bin}` }, dataMount: m.dataMount };
          await sweepReadiness({ inboxRoot: fixedRoot,
            role: { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS },
            hosts: factsOf(fixedLedger, later).filter(h => h.host === m.host), policy: p, done: null, tipEpoch, now: () => later,
            tabRoots: { root: fixedRoot, seatRoot: fixedRoot }, ssh, apply: liveApply(p, ssh), gapRepairs: () => ['data_disk'],
            writeRows: rows => liveWriteRows(rows, fixedLedger, later),
          });
        }
        assert.equal(readFileSync(join(writing.dataMount, 'fleet-work', 'written-during-copy.txt'), 'utf8'), 'new\n');
        assert.equal(readFileSync(join(writing.home, 'fleet-work', 'shard-marker.txt'), 'utf8'), 'keep');
        assert.equal(readdirSync(writing.home).filter(f => f.includes('.moving-')).length, 0);
        assert.equal(readFileSync(join(full.home, 'fleet-work', 'shard-marker.txt'), 'utf8'), 'keep');
        const attention = failures(fixedRoot).filter(r => r.closed === undefined && r.line.startsWith('Needs attention: a work folder'));
        assert.deepEqual(attention.map(r => [r.ref, r.evidence]), [['aws11-full', `${join(full.home, 'fleet-work')} (the data disk has no room for it)`]]);

        ctx.recorder.event('c1-restored', {
          host: 'aws11',
          bundle: 'B-SHARD',
          proof: closedRow.proof,
          bundles: viewAfterHeal.bundles,
          probes,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: probes });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? (err.stack ?? err.message) : String(err);
        return simWorldFailure(msg.replace(/\s+/g, ' ').slice(0, 400));
      }
    },
  },
];
