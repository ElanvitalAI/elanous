// bun src/rtcu/reversible-run.ts config-change < change.ps1
// The ledger supplies the carrier, VM and base name. Only a verified outcome and script digest leave the guest.
import { createHash, randomUUID } from 'node:crypto';
import { prlTransportOptions, runnerPolicy } from '../land-graph/win-receipt-runner-policy.js';
import {
  baseSnapshot, carrierSh, guest, prlRun, prlTarget, prlVmLock, type CarrierSh, type PrlRun,
} from '../land-graph/win-scenario-prlctl-transport.js';
import type { SelectedVmHost } from './cross-os-one-mac.js';
import { runReversibly } from './reversible-computer.js';

export async function runReversibleScript(kind: string, script: string, options: {
  ledgerPath?: string;
  connect?: (host: string) => { run: PrlRun; sh: CarrierSh };
} = {}) {
  if (!script.trim()) throw Error('Provide a non-empty PowerShell script on stdin');
  const policy = runnerPolicy();
  const p = policy.prl;
  const tag = (h: SelectedVmHost, axis: string) => {
    const values = h.tags.filter(t => t.startsWith(axis + ':'));
    return values.length === 1 ? values[0]!.slice(axis.length + 1) : undefined;
  };
  const sha256 = createHash('sha256').update(script).digest('hex');
  let unlock: (() => void) | undefined;
  let run: PrlRun;
  try {
    return await runReversibly({ kind, say: 'Try a PowerShell script in a VM' },
      { graph: 'rtcu-reversible', run: randomUUID(), node: 'reversible' }, {
        ledgerPath: options.ledgerPath,
        eligible: h => !!tag(h, p.vm_tag) && !!tag(h, p.snapshot_tag),
        vmTargetFor(h) {
          const target = prlTarget({ prlHost: h.host, prlVm: tag(h, p.vm_tag), prlSnapshot: tag(h, p.snapshot_tag) });
          const connection = options.connect?.(target.host) ?? { run: prlRun(target.host), sh: carrierSh(target.host) };
          run = connection.run;
          const lock = prlVmLock(target, { run, sh: connection.sh, dir: p.lock_dir, ttlSec: p.lock_ttl_sec });
          if ('reason' in lock) throw Error(lock.reason);
          unlock = lock.unlock;
          const base = baseSnapshot(run, target.vm, target.snapshot);
          if ('reason' in base) throw Error(base.reason);
          return { vm: target.vm, snapshot: base.id };
        },
        prlRun: (args, ms) => run(args, ms),
        async runInVm({ target }) {
          const { retry, settle, denyGuestPaths } = prlTransportOptions(policy);
          const g = guest(run, target.vm, policy.timeout_sec * 1000, undefined, { retry, settle });
          try {
            await g.ready();
            // Only an explicit negative probe is safe. An empty or garbled reply cannot prove isolation.
            const exposed = denyGuestPaths.map(path => `(Test-Path -LiteralPath '${path}' -ErrorAction Stop)`).join(' -or ');
            const probe = run(['exec', target.vm, '--current-user', p.pwsh, '-NoProfile', '-NonInteractive',
              '-Command', `if (${exposed}) { 'shared' } else { 'isolated' }`], policy.timeout_sec * 1000);
            if (probe.timedOut || probe.status !== 0 || probe.stdout.trim() !== 'isolated') throw Error('Isolation unverified');
            g.mkdir();
            g.put('task.ps1', Buffer.from('\uFEFF' + script));
            // No retry for the task. Missing completion (including a dropped connection) is not a task failure.
            const marker = randomUUID();
            const r = g.exec(`$ErrorActionPreference='Stop'; try { & .\\task.ps1 *> $null; ` +
              `if (!$? -or $LASTEXITCODE) { throw 'failed' }; '${marker}:ok' } catch { '${marker}:failed' }`);
            const result = r.stdout.trim();
            if (result === marker + ':failed') return { ok: false, reason: 'The PowerShell task reported an error' };
            if (result === marker + ':ok') return { ok: true, reason: 'PowerShell completed successfully',
              receipt: { what: `${kind} script completed in the VM`, sha256 } };
          } catch { /* Never copy guest output or transport exceptions to the card. */ }
          return { ok: false, unavailable: true, reason: 'Guest unavailable' };
        },
      });
  } finally {
    unlock?.();
  }
}

if (import.meta.main) {
  const card = await runReversibleScript(process.argv[2] ?? '', await Bun.stdin.text());
  console.log(JSON.stringify(card));
  process.exitCode = card.status === 'done' ? 0 : 1;
}
