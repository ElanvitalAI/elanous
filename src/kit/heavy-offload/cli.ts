// `eln offload` — HEAVY-OFFLOAD's first-class door (GATE-INTAKE §11). bin/elanous.mjs routes `offload` here before the command
// registry loads (a heavy command's caller must not pay the whole CLI start-up) — it is not a registry command.
//   eln offload run [--class <c>] [--by <seat>] [--remote [--allow-local]] [--tool-path <p>] -- <cmd…>   rc · stdout · stderr of the remote run
//   eln offload kpi [--window <min>] [--json]       heavy CPU seconds left on this host · offloads · refusals · wait p50
//   eln offload ledger [--rows <n>]                 the newest ledger rows
//   eln offload shims install [--dir <d>] [--json]  copy bin/offload-shim → paths.shim_dir ⊕ shim-rules.sh (class globs)

const USAGE = 'usage: eln offload run [--class <c>] [--by <seat>] [--remote [--allow-local]] [--tool-path <p>] -- <cmd…> | kpi [--window <min>] [--json] | ledger [--rows <n>] | shims install [--dir <d>] [--json] · exit 75 = ran nowhere (no host in the wait · infra · runaway)';

export async function runOffloadCli(args: readonly string[]): Promise<number> {
  const live = await import('./live.js');
  const sub = args[0];
  const flag = (name: string, rest: readonly string[]): string | undefined => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
  if (sub === 'run') {
    const dd = args.indexOf('--');
    if (dd < 0 || dd === args.length - 1) { process.stderr.write(`${USAGE}\n`); return 2; }
    const opts = args.slice(1, dd);
    const r = live.offloadRun({ cmd: args.slice(dd + 1), cls: flag('--class', opts), by: flag('--by', opts), toolPath: flag('--tool-path', opts), forceRemote: opts.includes('--remote'), allowLocal: opts.includes('--allow-local') });
    return r.rc;
  }
  if (sub === 'kpi') {
    const k = live.liveKpi({ windowMin: Number(flag('--window', args)) || undefined });
    if (args.includes('--json')) { process.stdout.write(`${JSON.stringify(k)}\n`); return 0; }
    process.stdout.write(`offload ${k.windowMin}m · remote ${k.remote.n} (${k.remote.sec}s · ${Object.entries(k.remote.hosts).map(([h, n]) => `${h} ${n}`).join(' · ') || '-'}) · HQ heavy CPU ${k.hqHeavyCpuSec}s (local ${k.local.n}: ${Object.entries(k.local.why).map(([w, n]) => `${w} ${n}`).join(' · ') || '-'}) · refused ${k.refused.n} (${Object.entries(k.refused.why).map(([w, n]) => `${w} ${n}`).join(' · ') || '-'}) · wait p50 ${k.waitP50Sec ?? '-'}s · share ${k.offloadShare ?? '-'} · in flight ${k.inFlight}\n`);
    return 0;
  }
  if (sub === 'ledger') {
    const { expandHome } = await import('./index.js');
    const { homedir } = await import('node:os');
    const rows = live.readLedger(expandHome(live.loadOffloadPolicy().paths.ledger, homedir())).slice(-(Number(flag('--rows', args)) || 20));
    for (const r of rows) process.stdout.write(`${r.at.slice(0, 19)} ${r.by} ${r.cls} ${r.where}${r.host ? `@${r.host}` : ''} rc ${r.rc ?? '-'} wait ${r.waitSec}s run ${r.runSec}s${r.cpuSec !== null ? ` cpu ${r.cpuSec}s` : ''}${r.why ? ` · ${r.why.slice(0, 80)}` : ''} · ${r.cmd.slice(0, 80)}\n`);
    return 0;
  }
  if (sub === 'shims' && args[1] === 'install') {
    const { elanousBinDir } = await import('../../instance/cli-bin.js');
    const { join } = await import('node:path');
    const r = live.installShims({ eln: [join(elanousBinDir(), 'eln')], dir: flag('--dir', args) });
    process.stdout.write(args.includes('--json') ? `${JSON.stringify(r)}\n` : `shims ${r.tools.join(' · ')} → ${r.dir} · rules ${r.rules} (put ${r.dir} first on the HQ PATH)\n`);
    return 0;
  }
  process.stderr.write(`${USAGE}\n`);
  return sub ? 2 : 0;
}
