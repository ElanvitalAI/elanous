import type { Command } from 'commander';

const stateRoot = () => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();

export function registerReapCommands(res: Command): void {
  const reap = res.command('reap').description('TEST-UNIVERSE-REAPER — clean expired test universes by exact PID and stale Git locks on sanitized hosts')
    .option('--apply', 'kill (default: dry run — list only)').option('--dry-run', 'list only (default)').option('--host <h>', 'one host (default: all sanitized hosts)').option('--json')
    .action(async (o: { apply?: boolean; host?: string; json?: boolean }) => {
      const { resourceFacts, sanitizeHosts } = await import('../kit/resource-facts/index.js');
      const r = await import('../guardian-agent/reaper.js');
      const { reapHostGitLocks } = await import('../kit/reap/index.js');
      const { hostname } = await import('node:os');
      const me = hostname().split('.')[0]!.toLowerCase();
      const out: Array<{ host: string; candidates: number; killed: number[]; skipped: number[]; gitLocks?: ReturnType<typeof reapHostGitLocks>; error?: string }> = [];
      for (const host of o.host ? [o.host] : sanitizeHosts(resourceFacts().hosts)) {
        const procs = r.listProcs(host);
        if (!procs) { out.push({ host, candidates: 0, killed: [], skipped: [], error: 'could not list processes' }); continue; }
        const gitLocks = reapHostGitLocks(host, stateRoot(), process.env.ELANOUS_TRACK || 'cli', !!o.apply);
        if (!o.json) {
          for (const c of gitLocks.candidates) console.log(`${host}\t${c.kind}\t${c.ageMs}ms\t${c.file}`);
          for (const c of gitLocks.removed) console.log(`${host}\tremoved\t${c.file}\tbackup ${c.backupPath}`);
          for (const e of gitLocks.errors) console.error(`${host} Git lock reap: ${e.reason}${e.file ? ` · ${e.file}` : ''}`);
        }
        const cands = r.planReap(procs, host === me ? r.readLocalRegistry(stateRoot()) : r.remoteRegistry(host), Date.now(), { self: host === me ? new Set([process.pid, process.ppid]) : new Set() });
        if (!o.apply) { out.push({ host, candidates: cands.length, gitLocks, killed: [], skipped: [] }); if (!o.json) for (const c of cands.slice(0, 30)) console.log(`${host}\t${c.pid}\t${Math.round(c.ageMs / 3_600_000)}h\t${c.cpu}%\t${c.why}\t${c.command.slice(0, 90)}`); continue; }
        const k = r.killExact(host, cands);
        for (const c of cands) if (k.killed.includes(c.pid)) r.auditReap(stateRoot(), { at: new Date().toISOString(), host, pid: c.pid, pgid: c.pgid, why: c.why, command: c.command.slice(0, 120), by: process.env.ELANOUS_TRACK || 'cli' });
        out.push({ host, candidates: cands.length, gitLocks, killed: k.killed, skipped: k.skipped });
      }
      if (o.json) console.log(JSON.stringify(out));
      else for (const x of out) console.log(`${x.host}: ${x.error ?? `${x.candidates} candidate(s)${o.apply ? ` · killed ${x.killed.length} · skipped ${x.skipped.length}` : ' (dry run — --apply to kill)'}`}`);
    });
  reap.command('register').description('A test-universe launcher registers its process group with a TTL (default 2h)')
    .requiredOption('--by <launcher>').option('--pid <n>', 'leader pid (default: parent of this command)').option('--pgid <n>').option('--ttl <dur>', '30m · 2h', '2h').option('--cmd <text>', 'command prefix of the leader', '')
    .action(async (o: { by: string; pid?: string; pgid?: string; ttl: string; cmd: string }) => {
      const r = await import('../guardian-agent/reaper.js');
      const { parseTtl } = await import('../hold-ledger/hold-ledger.js');
      const pid = o.pid ? Number(o.pid) : process.ppid;
      const ok = r.registerTestUniverse(stateRoot(), { pid, ...(o.pgid ? { pgid: Number(o.pgid) } : {}), cmd: o.cmd, ttlMs: parseTtl(o.ttl), by: o.by });
      console.log(ok ? `registered pid ${pid} ttl ${o.ttl} (${o.by})` : 'register failed (fail-open)');
    });
  res.command('host').description('Host placement (guardian · PREGATE-HOST-BALANCE · PREGATE-HOST-SPREAD)').command('pick').description('Load + capacity + in-flight spread host pick (review/hand-first hosts deprioritized for pregate; spills to approved cloud VMs)')
    .option('--json').option('--allow-paid', 'consider approved paid cloud VMs (default: enabled for approved VMs)').option('--reserved <csv>', 'hosts to skip')
    .option('--purpose <purpose>', 'route purpose (pregate · full-gate · tsc · test-run · review)', 'pregate')
    .option('--no-record', 'do not record pick in burst dispatch ledger')
    .action(async (o: { json?: boolean; allowPaid?: boolean; reserved?: string; purpose: string; record?: boolean }) => {
      // PREGATE-HOST-SPREAD: delegate to kit/resource-facts load + capacity + inflight spread (RES ledger + approved cloud VMs).
      const f = await import('../kit/resource-facts/index.js');
      const purpose = f.isRoutePurpose(o.purpose) ? o.purpose : 'pregate';
      const exclude = (o.reserved ?? '').split(',').map(s => s.trim()).filter(Boolean);
      const r = f.pickHost(purpose, { exclude, ...(o.record === false ? { recordDispatch: false } : {}) });
      if (o.json) console.log(JSON.stringify(r)); else { console.log(r.host ?? ''); console.error(r.why); }
      if (!r.host) process.exitCode = 1;
    });
}
