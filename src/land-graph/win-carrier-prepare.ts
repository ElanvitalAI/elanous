// Observation: preparation result + the registry's audit. Decision: verified app folder and guest readiness.
// Repair/handoff: never delete snapshots; a failed/proposed registry write reports the new snapshot for adoption.
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pwshRuntimeLock } from '../platform/win-pwsh-runtime.js';
import { writeHostConfirmed, type HostWrite } from '../resource-ledger/host-registry.js';
import { debug } from '../debug/log.js';
import { resourceFacts } from '../kit/resource-facts/index.js';
import { pickTarget, type Host } from './win-receipt-runner-target.js';
import { prlTransportOptions, runnerPolicy } from './win-receipt-runner-policy.js';
import { baseSnapshot, carrierShare, carrierSh, guest, prlRun, prlVmLock, type PrlRun, type CarrierSh, type CarrierShare } from './win-scenario-prlctl-transport.js';

/** ZIP layout: bun/bun.exe, node_modules/, runtime/{pwsh.exe,pwsh.dll,...}. No system shell installation. */
export function prepareScript(hash: string, p = runnerPolicy()) {
  const lock = pwshRuntimeLock();
  return `$ErrorActionPreference='Stop'
if ((Get-FileHash bundle.zip -Algorithm SHA256).Hash -ne '${hash}') { throw 'Bundle hash mismatch' }
Expand-Archive -LiteralPath bundle.zip -DestinationPath stage
${lock.coreFiles.map(f => `$s = Get-AuthenticodeSignature -LiteralPath 'stage/runtime/${f}'
if ($s.Status -ne 'Valid' -or !($s.SignerCertificate.Subject -eq '${lock.signer}' -or $s.SignerCertificate.Subject.StartsWith('${lock.signer},'))) { throw 'Runtime signature invalid' }`).join('\n')}
$marker = Get-Content -Raw 'stage/runtime/.elanous-runtime.json' | ConvertFrom-Json
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
$pin = if ($arch -eq 'arm64') { '${lock.arch.arm64.sha256}' } else { '${lock.arch.x64.sha256}' }
if ($marker.schema -ne 1 -or $marker.version -ne '${lock.version}' -or $marker.arch -ne $arch -or $marker.zipSha256 -ne $pin) { throw 'Runtime marker mismatch' }
$v = & './stage/runtime/pwsh.exe' -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()'
if ($LASTEXITCODE -ne 0 -or $v -ne '${lock.version}') { throw 'Runtime version mismatch' }
& './stage/bun/bun.exe' --version
if ($LASTEXITCODE -ne 0 -or !(Test-Path 'stage/node_modules' -PathType Container)) { throw 'Bundle incomplete' }
New-Item -ItemType Directory -Force '${p.prl.prepare.root}' | Out-Null
Copy-Item -Path 'stage/*' -Destination '${p.prl.prepare.root}' -Recurse -Force
New-Item -ItemType Directory -Force '${p.main_root}' | Out-Null
& '${p.prl.pwsh}' -NoProfile -NonInteractive -Command 'if (!$IsWindows) { exit 1 }'
if ($LASTEXITCODE -ne 0) { throw 'Installed runtime failed' }
`;
}

export async function prepareCarrier(o: { host: string; bundle: string; by: string; hosts?: readonly Host[];
  run?: PrlRun; sh?: CarrierSh; share?: CarrierShare; record?: (w: HostWrite) => Promise<{ result: string; why: string }> }) {
  const p = runnerPolicy(), po = prlTransportOptions(p);
  const hosts = o.hosts ?? resourceFacts({ fresh: true }).hosts;
  const row = hosts.find(h => h.host === o.host);
  const target = pickTarget(row ? [row] : [], p, false);
  if ('reason' in target || target.kind !== 'prl') throw Error('Expected a registered Windows carrier');
  const run = o.run ?? prlRun(target.host), sh = o.sh ?? carrierSh(target.host);
  const share = o.share ?? carrierShare(target.host, po.share);
  const lock = prlVmLock(target, { run, sh, dir: p.prl.lock_dir, ttlSec: p.prl.lock_ttl_sec });
  if ('reason' in lock) throw Error(lock.reason);
  const must = (args: string[]) => { const r = run(args, p.timeout_sec * 1000); if (r.status !== 0 || r.timedOut) throw Error('Carrier prepare: ' + args[0]); return r.stdout; };
  try {
    const hash = createHash('sha256').update(readFileSync(o.bundle)).digest('hex');
    // Configure only the dedicated share. Disable home/all-disks sharing before guest access.
    const path = sh(`mkdir -p "$HOME/${p.prl.host_share}" && cd "$HOME/${p.prl.host_share}" && pwd`);
    if (path.status !== 0 || !path.stdout.trim().startsWith('/')) throw Error('Carrier share directory');
    must(['set', target.vm, '--shf-host-defined', 'off', '--shf-host', 'off']);
    const shareArgs = [p.prl.host_share, '--path', path.stdout.trim(), '--mode', p.prl.prepare.share_mode, '--enable'];
    if (run(['set', target.vm, '--shf-host-set', ...shareArgs], p.timeout_sec * 1000).status !== 0)
      must(['set', target.vm, '--shf-host-add', ...shareArgs]);
    must(['set', target.vm, '--shf-host', 'on']);
    const state = must(['status', target.vm]).trim().split(/\s+/).at(-1);
    if (state !== 'running') must([state === 'suspended' ? 'resume' : 'start', target.vm]);
    const g = guest(run, target.vm, p.timeout_sec * 1000, undefined, { ...po, share });
    await g.ready(); g.mkdir();
    if (g.visible(p.prl.deny_guest_paths)) throw Error('Home share visible');
    g.putFile('bundle.zip', o.bundle);
    g.put('prepare.ps1', Buffer.from('\ufeff' + prepareScript(hash, p)));
    g.script('prepare.ps1');
    g.exec(`Set-Location $env:TEMP; Remove-Item -LiteralPath ${g.dir} -Recurse -Force`);
    if (!must(['status', target.vm]).trim().endsWith(' running')) throw Error('Guest is not running');
    const snapshot = p.prl.prepare.snapshot_prefix + '-' + randomUUID();
    must(['snapshot', target.vm, '--name', snapshot]);
    const created = baseSnapshot(run, target.vm, snapshot);
    if ('reason' in created) throw Error(created.reason);
    const write = await (o.record ?? writeHostConfirmed)({ op: 'tag', host: target.host, by: o.by,
      reason: 'Verified Elanous carrier runtime; new running base ' + snapshot,
      removeTags: row!.tags?.filter(t => t.startsWith(p.prl.snapshot_tag + ':')),
      addTags: [p.prl.snapshot_tag + ':' + snapshot] });
    debug.log('carrier.prepare', 'snapshot-recorded', { host: target.host, snapshot, result: write.result });
    return { host: target.host, snapshot, id: created.id, result: write.result, why: write.why };
  } catch (error) {
    debug.log('carrier.prepare', 'failed', { host: target.host, error: String(error) }); throw error;
  } finally { try { share.cleanup(); } finally { lock.unlock(); } }
}
