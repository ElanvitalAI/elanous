// bun src/rtcu/reversible-run.ts config-change < change.ps1
// Apply on the target Windows PC: bun src/rtcu/reversible-run.ts --apply config-change change.ps1
// Observation: VM card + apply outcome. Basis: receipt digest + explicit confirmation.
// Recovery: unverified PC execution consumes approval and asks for inspection; it is never retried.
// The ledger supplies the carrier, VM and base name. Only a verified outcome and script digest leave the guest.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { createHash, randomUUID } from 'node:crypto';
import { importVmResult } from './vm-result-import.js';
import { prlTransportOptions, runnerPolicy } from '../land-graph/win-receipt-runner-policy.js';
import {
  baseSnapshot, carrierSh, guest, prlRun, prlTarget, prlVmLock, type CarrierSh, type PrlRun,
} from '../land-graph/win-scenario-prlctl-transport.js';
import type { SelectedVmHost } from './cross-os-one-mac.js';
import { applyToRealPc, runReversibly, type ReversibleCard, type ReversibleDeps, type RiskyTask } from './reversible-computer.js';

export async function runReversibleScript(kind: string, script: string, options: {
  ledgerPath?: string;
  connect?: (host: string) => { run: PrlRun; sh: CarrierSh };
  fileToOpen?: RiskyTask['fileToOpen'];
  fileInVm?: ReversibleDeps['fileInVm'];
  /** Trusted owner verification, not a host tag. File viewing stays closed without it. */
  verifyFileGuest?: (target: { host: string; vm: string; snapshot: string }) => boolean;
} = {}) {
  if (!script.trim() && !options.fileToOpen) throw Error('Provide a non-empty PowerShell script on stdin');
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
    return await runReversibly({ kind, say: options.fileToOpen ? 'Show what the file contains' : 'Try a PowerShell script in a VM',
      ...(options.fileToOpen ? { fileToOpen: options.fileToOpen } : {}) },
      { graph: 'rtcu-reversible', run: randomUUID(), node: 'reversible' }, {
        ledgerPath: options.ledgerPath,
        fileInVm: options.fileInVm,
        eligible: h => !!tag(h, p.vm_tag) && !!tag(h, p.snapshot_tag),
        vmTargetFor(h) {
          const target = prlTarget({ prlHost: h.host, prlVm: tag(h, p.vm_tag), prlSnapshot: tag(h, p.snapshot_tag) });
          if (options.fileToOpen && options.verifyFileGuest?.(target) !== true) throw Error('Guest ownership unverified');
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

/** Local bindings are read separately from the VM card; the guest never chooses PC paths.
 * bun src/rtcu/reversible-run.ts import-result bindings.json diff-id --confirm < card.json
 */
export async function importReversibleResult(input: string, bindingsPath: string, diffId: string, confirmed: boolean) {
  try {
    return await importVmResult(JSON.parse(input), { confirmed, diffId }, JSON.parse(readFileSync(bindingsPath, 'utf8')));
  } catch {
    return { applied: false, why: 'Provide a valid result card and local target bindings' };
  }
}

/** One in-memory approval session: retain the original script, export only the VM card/receipt. */
export async function confirmReversibleScript(card: ReversibleCard, script: string, ports: {
  confirm: (card: ReversibleCard) => Promise<boolean>;
  execute: (script: string) => Promise<void>;
}) {
  if (card.status !== 'done' || !card.restore?.withinTarget || !card.receipt?.sha256
    || card.receipt.sha256 !== createHash('sha256').update(script).digest('hex')) {
    return { applied: false, why: 'no verified VM receipt for this script' };
  }
  // The UI receives a copy, never the authority-bearing card or executable content.
  const confirmed = await ports.confirm(structuredClone(card));
  return applyToRealPc(card, { confirmed }, async () => ports.execute(script));
}

if (import.meta.main && process.argv[2] === '--apply') {
  // File input leaves stdin available for an explicit local-PC confirmation.
  // This door executes on this Windows PC only; no remote target can be substituted after approval.
  if (process.platform !== 'win32' || !process.stdin.isTTY || !process.argv[4]) {
    throw Error('Use --apply <kind> <script.ps1> in an interactive terminal on the target Windows PC');
  }
  const script = readFileSync(process.argv[4], 'utf8');
  const card = await runReversibleScript(process.argv[3] ?? '', script);
  console.log(JSON.stringify(card));
  const outcome = await confirmReversibleScript(card, script, {
    async confirm() {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try { return await terminal.question('VM verified. Apply this script once to this PC? Type APPLY: ') === 'APPLY'; }
      finally { terminal.close(); }
    },
    async execute(body) {
      const policy = runnerPolicy();
      const command = `$ErrorActionPreference='Stop'; & { ${body}\n }; if (!$? -or $LASTEXITCODE) { exit 1 }`;
      const result = spawnSync(policy.prl.pwsh, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64')], {
        env: process.env, timeout: policy.timeout_sec * 1000, stdio: 'ignore', windowsHide: true,
      });
      if (result.error || result.status !== 0) throw Error('PC execution unverified');
    },
  });
  console.log(JSON.stringify(outcome));
  process.exitCode = outcome.applied ? 0 : 1;
} else if (import.meta.main && process.argv[2] === 'import-result') {
  const result = await importReversibleResult(await Bun.stdin.text(), process.argv[3] ?? '', process.argv[4] ?? '',
    process.argv.length === 6 && process.argv[5] === '--confirm');
  console.log(JSON.stringify(result));
  process.exitCode = result.applied ? 0 : 1;
} else if (import.meta.main) {
  const card = await runReversibleScript(process.argv[2] ?? '', await Bun.stdin.text());
  console.log(JSON.stringify(card));
  process.exitCode = card.status === 'done' ? 0 : 1;
}
