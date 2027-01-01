// bun src/rtcu/reversible-run.ts config-change < change.ps1
// bun src/rtcu/reversible-run.ts --open-file attachment.txt --owned-guest <host> <vm> <snapshot>
// The explicit guest names are the local operator's assertion of ownership and disposability.
// Apply on the target Windows PC: bun src/rtcu/reversible-run.ts --apply config-change change.ps1
// Observation: VM card + apply outcome. Basis: receipt digest + explicit confirmation.
// Recovery: unverified PC execution consumes approval and asks for inspection; it is never retried.
// The ledger supplies the carrier, VM and base name. A task may write result-diffs.json in its working directory.
// Only validated explicit text diffs, a verified outcome and script digest leave the guest.
import { closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { writePs1File } from '../platform/win-ps1-write.js';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { createHash, randomUUID } from 'node:crypto';
import { importVmResult } from './vm-result-import.js';
import { copyResultDiffs } from './vm-result-diff.js';
import { prlTransportOptions, runnerPolicy } from '../land-graph/win-receipt-runner-policy.js';
import {
  baseSnapshot, carrierSh, guest, prlRun, prlTarget, prlVmLock, type CarrierSh, type PrlRun,
} from '../land-graph/win-scenario-prlctl-transport.js';
import type { SelectedVmHost } from './cross-os-one-mac.js';
import { psQuote } from '../platform/ps-quote.js';
import { applyToRealPc, runReversibly, type ReversibleCard, type ReversibleDeps, type RiskyTask } from './reversible-computer.js';

export type FileGuestTarget = { host: string; vm: string; snapshot: string };

/** The ordinary CLI uses this same dispatcher. File viewing is an explicit local operator opt-in. */
export async function runReversibleCli(args: string[], stdin: string, ports: {
  ledgerPath?: string;
  connect?: (host: string) => { run: PrlRun; sh: CarrierSh };
} = {}) {
  if (args[0] !== '--open-file') return runReversibleScript(args[0] ?? '', stdin, ports);
  // Explicitly name the operator-owned disposable guest; ledger tags alone do not establish ownership.
  if (args.length !== 6 || args[2] !== '--owned-guest')
    throw Error('Use --open-file <path> --owned-guest <host> <vm> <snapshot> for an operator-owned disposable guest');
  const path = args[1]!;
  const extension = extname(path).toLowerCase();
  // A text-only viewer avoids file associations, executable content and password/UAC dialogs.
  if (extension !== '.txt') throw Error('Only .txt files can be viewed by this reader');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 5 * 1024 * 1024) throw Error('Expected a regular text file of at most 5 MB');
  const owned = prlTarget({ prlHost: args[3], prlVm: args[4], prlSnapshot: args[5] });
  let activeRun: PrlRun;
  const policy = runnerPolicy();
  let reader: ReturnType<typeof guest>;
  return runReversibleScript('unknown-app', '', {
    ...ports,
    fileToOpen: { path, bytes: stat.size, sha256: '' },
    verifyFileGuest: t => t.host === owned.host && t.vm === owned.vm && t.snapshot === owned.snapshot,
    connect(host) {
      const connection = ports.connect?.(host) ?? { run: prlRun(host), sh: carrierSh(host) };
      activeRun = connection.run;
      return connection;
    },
    fileInVm: {
      async copyIn(vm, file) {
        const opts = prlTransportOptions(policy);
        reader = guest(activeRun, vm, policy.timeout_sec * 1000, undefined, { retry: opts.retry, settle: opts.settle });
        await reader.ready();
        if (reader.visible(opts.denyGuestPaths)) throw Error('Isolation unverified');
        reader.mkdir();
        // Read the original only here, after the network and isolation checks.
        const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
        try {
          const current = fstatSync(fd);
          if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino || current.size > 5 * 1024 * 1024) throw Error('File changed');
          const bytes = readFileSync(fd);
          if (bytes.length > 5 * 1024 * 1024) throw Error('File too large');
          reader.put('attachment.txt', bytes);
        } finally { closeSync(fd); }
      },
      async read() {
        // Show bounded text in a non-executing UI, then capture its screen in the guest.
        const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ` +
          `$text=[IO.File]::ReadAllText((Join-Path (Get-Location) 'attachment.txt')); ` +
          `if($text.Length -gt 20000){$text=$text.Substring(0,20000)}; ` +
          `[IO.File]::WriteAllText((Join-Path (Get-Location) 'view.txt'),$text,[Text.Encoding]::UTF8); ` +
          `$f=New-Object Windows.Forms.Form; $f.Text='From the file'; $f.Width=900; $f.Height=650; ` +
          `$t=New-Object Windows.Forms.TextBox; $t.Multiline=$true; $t.ReadOnly=$true; $t.ScrollBars='Both'; $t.Dock='Fill'; $t.Text=$text; $f.Controls.Add($t); ` +
          `$f.Show(); $f.Activate(); [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 500; ` +
          `$b=[Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; ` +
          `$g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size); ` +
          `$bmp.Save((Join-Path (Get-Location) 'view.png'),[Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose(); $f.Dispose()`;
        reader.exec(script);
        return { text: reader.get('view.txt').toString('utf8').replace(/^\uFEFF/, ''), pngBase64: reader.get('view.png').toString('base64') };
      },
    },
  });
}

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
            if (result === marker + ':ok') {
              // This optional file is the task's explicit export, not a filesystem scan or guest-selected PC path.
              let diffs;
              try {
                const exported = g.exec("if (Test-Path -LiteralPath 'result-diffs.json' -PathType Leaf) { " +
                  "$f = Get-Item -LiteralPath 'result-diffs.json'; if ($f.Length -le 1048576) { " +
                  "[Convert]::ToBase64String([IO.File]::ReadAllBytes($f.FullName)) } }");
                if (exported.stdout.trim()) diffs = copyResultDiffs(JSON.parse(Buffer.from(exported.stdout.trim(), 'base64').toString('utf8').replace(/^\uFEFF/u, '')));
              } catch { /* No valid explicit export: keep the successful receipt without diffs. */ }
              return { ok: true, reason: 'PowerShell completed successfully',
                receipt: { what: `${kind} script completed in the VM`, sha256, ...(diffs ? { diffs } : {}) } };
            }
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

/** Execute a VM-verified PowerShell script in file context so $PSScriptRoot and $PSCommandPath match VM runs. */
export function executeVerifiedScriptOnPc(body: string, deps: {
  spawn?: (command: string, args: readonly string[], options: SpawnSyncOptions) => { error?: Error; status: number | null };
  pwsh?: string;
  timeoutMs?: number;
} = {}): void {
  const policy = runnerPolicy();
  const dir = mkdtempSync(join(tmpdir(), 'rtcu-pc-'));
  const taskPath = join(dir, 'task.ps1');
  try {
    writePs1File(taskPath, body, 'w', 0o600);
    const command = `$ErrorActionPreference='Stop'; & ${psQuote(taskPath)}; if (!$? -or $LASTEXITCODE) { exit 1 }`;
    const run = deps.spawn ?? spawnSync;
    const result = run(deps.pwsh ?? policy.prl.pwsh, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(command, 'utf16le').toString('base64')], {
      env: process.env, timeout: deps.timeoutMs ?? policy.timeout_sec * 1000, stdio: 'ignore', windowsHide: true,
    });
    if (result.error || result.status !== 0) throw Error('PC execution unverified');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    execute: async body => executeVerifiedScriptOnPc(body),
  });
  console.log(JSON.stringify(outcome));
  process.exitCode = outcome.applied ? 0 : 1;
} else if (import.meta.main && process.argv[2] === 'import-result') {
  const result = await importReversibleResult(await Bun.stdin.text(), process.argv[3] ?? '', process.argv[4] ?? '',
    process.argv.length === 6 && process.argv[5] === '--confirm');
  console.log(JSON.stringify(result));
  process.exitCode = result.applied ? 0 : 1;
} else if (import.meta.main) {
  const args = process.argv.slice(2);
  const card = await runReversibleCli(args, args[0] === '--open-file' ? '' : await Bun.stdin.text());
  console.log(JSON.stringify(card));
  process.exitCode = card.status === 'done' ? 0 : 1;
}
