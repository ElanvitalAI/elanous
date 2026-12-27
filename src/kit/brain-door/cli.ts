// `eln brain status|for|report|probe` — the brain door's CLI (GUARDIAN-BRAIN-ROUTER ⑤). Observe first: every refusal and every skip
// prints its reason; `--json` for graphs and other hosts (the guardian's remote probe reads `eln brain probe --json` over host-exec).
import { spawnSync } from 'node:child_process';
import type { Command } from 'commander';
import { liveBrainDoor, statusCanThink, thisHost, type StatusRow } from './live.js';
import { liveProbePorts, pingAndRecord, probeHere } from './probe.js';

const pct = (n: number | null) => (n === null ? '?' : `${Math.round(n)}%`);
const t = (s: string | null) => (s ? s.slice(5, 16).replace('T', ' ') : '-');

/** Vendors whose CLI login decides on each host — an unmeasured one is unknown, not «can think». */
const SIGNIN_CHECKED = new Set(['agy', 'claude', 'grok']);

export function statusLines(rows: readonly StatusRow[]): string[] {
  const out = ['host       provider    account                 sign-in  window(used/cap)  resets        pace     last ok      last fail            now'];
  for (const r of rows) {
    const win = r.leftUsd !== null ? `$${r.leftUsd.toFixed(0)} left` : `${pct(r.usedPercent)}/${r.capPercent === null ? '-' : `${r.capPercent}%`}`;
    out.push([
      r.host.padEnd(10), r.provider.padEnd(11), r.account.slice(0, 23).padEnd(23),
      (r.signedIn === null ? '?' : r.signedIn ? 'yes' : 'NO').padEnd(8), win.padEnd(17), t(r.resetsAt).padEnd(13), (r.pace ?? '-').padEnd(8),
      t(r.lastOkAt).padEnd(12), (r.lastFail ? `${r.lastFail.class} ${t(r.lastFail.at)}` : '-').padEnd(20),
      r.hold ? `HELD · ${r.hold.slice(0, 140)}` : !statusCanThink(r) ? `WINDOW FULL${r.resetsAt ? ` until ${t(r.resetsAt)}` : ''}` : r.signedIn === null && !r.lastOkAt && SIGNIN_CHECKED.has(r.provider) ? 'UNKNOWN · sign-in never measured here' : 'can think',
    ].join(' '));
  }
  return out;
}

export function registerBrainCommands(program: Command): void {
  const brain = program.command('brain').description('Brain door (수호자 두뇌 공급): which brain can think on which host now · one door for every consumer · failures feed it back');
  brain.command('status').description('The brain ledger: per host × provider/account — sign-in · window used/cap · reset · pace · last ok/fail · held or can think')
    .option('--host <host>', 'one host').option('--json')
    .action((o: { host?: string; json?: boolean }) => {
      const door = liveBrainDoor();
      const { errors } = door.policy();
      if (errors.length) console.error(`brain-door.yaml: ${errors.join(' · ')}`);
      const rows = door.status(o.host ? { host: o.host } : {});
      const success = Object.fromEntries((['implement', 'write', 'judge'] as const).map(w => [w, door.success(w)]));
      if (o.json) { console.log(JSON.stringify({ host: thisHost(), rows, success })); return; }
      for (const l of statusLines(rows)) console.log(l);
      for (const [work, list] of Object.entries(success)) if (list.length) console.log(`success · ${work}: ${list.map(s => `${s.provider} ${s.ok}/${s.runs}${s.counts ? '' : ' (too few to count)'}`).join(' · ')}`);
    });
  brain.command('for <role>').description('Ask the door: the brain for a role (implement · review · elan · autopsy · decompose · goal-authoring · voice · hand-<tier>) on a host')
    .option('--host <host>', 'the host the body runs on (default: this host)')
    .option('--tried <csv>', 'brains this run already tried (failover)')
    .option('--error <text>', 'the error of the last tried brain — reported to the receptor before asking again')
    .option('--json')
    .action((role: string, o: { host?: string; tried?: string; error?: string; json?: boolean }) => {
      const door = liveBrainDoor();
      const tried = (o.tried ?? '').split(',').map(x => x.trim()).filter(Boolean).map(id => ({ id }));
      if (o.error && tried.length) {
        const last = tried[tried.length - 1]!;
        const c = door.candidatesFor(role).find(x => x.id === last.id);
        if (c) door.report({ ...(o.host ? { host: o.host } : {}), candidate: { id: c.id, provider: c.provider, account: c.accounts.length === 1 ? c.accounts[0]! : null }, result: { ok: false, error: o.error }, consumer: 'eln brain for' });
      }
      const choice = door.ask({ role, ...(o.host ? { host: o.host } : {}), tried });
      if (o.json) console.log(JSON.stringify(choice));
      else {
        for (const s of choice.skipped) console.error(`skip ${s.id}: ${s.why}`);
        console.log(choice.ok ? `${choice.id} ${choice.provider}${choice.account ? `:${choice.account}` : ''}/${choice.model} — ${choice.why}` : `none — ${choice.refused}`);
      }
      if (!choice.ok) process.exitCode = 3;
    });
  brain.command('report <route>').description('Receptor: record a call result for a brain route (--ok, or --error <text> → classified · held for its class)')
    .requiredOption('--provider <usageProvider>', 'codex · claude · agy · grok · zai · openrouter')
    .option('--account <a>').option('--host <host>').option('--ok').option('--error <text>').option('--consumer <who>', 'who reports', 'cli').option('--json')
    .action((route: string, o: { provider: string; account?: string; host?: string; ok?: boolean; error?: string; consumer: string; json?: boolean }) => {
      if (!o.ok && !o.error) { console.error('report needs --ok or --error <text>'); process.exitCode = 2; return; }
      const r = liveBrainDoor().report({ ...(o.host ? { host: o.host } : {}), candidate: { id: route, provider: o.provider, account: o.account ?? null }, result: o.ok ? { ok: true } : { ok: false, error: o.error! }, consumer: o.consumer });
      console.log(o.json ? JSON.stringify(r) : `${route} ${r.class}${r.resetAt ? ` until ${r.resetAt}` : ''}`);
    });
  // HQ-ACP-RELAY — `eln brain relay serve|status|try|close` (a spot capsule thinks with HQ's session · tools stay on the spot)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('../../llm/brain-relay/cli.js') as typeof import('../../llm/brain-relay/cli.js')).registerBrainRelayCommands(brain);
  brain.command('probe').description('Probe this host: sign-in of every brain (provider-detect) ⊕ one tiny turn for a signed-in ACP brain with no fresh fact')
    .option('--no-ping', 'sign-in only (no turn)').option('--json').option('--capsule', 'Check the pinned capsule route credential')
    .action(async (o: { ping: boolean; json?: boolean; capsule?: boolean }) => {
      if (o.capsule) {
        const { hasLiveCapsuleBrain } = await import('../../worker/fleet-capsule-brain.js');
        const { parseAcpModelRef } = await import('../../llm/acp-llm/backends.js');
        const ref = parseAcpModelRef(process.env.ELANOUS_LLM_MODEL);
        let ready = hasLiveCapsuleBrain(process.env);
        if (ready && ref) {
          const row = (await (await import('../../llm/provider-detect.js')).detectProviders()).find(r => r.agent?.cli === ref.backend);
          const loggedIn = row?.agent?.loggedIn ?? null;
          if (typeof loggedIn === 'boolean') {
            ready = loggedIn;
          } else if (o.ping) {
            const door = liveBrainDoor();
            const { policy } = door.policy();
            try {
              const res = await pingAndRecord(door, policy, thisHost(), ref.backend, process.env.ELANOUS_LLM_MODEL!, liveProbePorts().ping, { nowMs: Date.now() });
              ready = res.ok;
            } finally {
              (await import('../../llm/acp-llm/pool.js')).reapAcpLlmPoolsSync();
            }
          } else {
            const { vendorSignedIn } = await import('./capsule-ready.js');
            ready = vendorSignedIn(ref.backend, loggedIn, script => {
              const r = spawnSync('sh', ['-c', script], { encoding: 'utf8', timeout: 90_000 });
              return r.status === 0 ? r.stdout : null;
            });
          }
        }
        console.log(JSON.stringify({ ready }));
        return;
      }
      const door = liveBrainDoor();
      const { policy, errors } = door.policy();
      if (!policy) { console.error(`brain-door.yaml: ${errors.join(' · ')}`); process.exitCode = 2; return; }
      const host = thisHost();
      const rows = await probeHere(door, policy, host, liveProbePorts(), { ping: o.ping, nowMs: Date.now() });
      if (o.json) console.log(JSON.stringify({ host, rows }));
      else for (const r of rows) console.log(`${host} ${r.provider.padEnd(11)} signed-in ${r.signedIn === null ? '?' : r.signedIn ? 'yes' : 'NO'} (${r.via}) · ping ${r.ping}${r.detail ? ` — ${r.detail}` : ''}`);
    });
}
