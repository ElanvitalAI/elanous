// `eln hand spawn | stop` — HAND-SPAWN-CLI (kit hand-spawn · graphs/policies/hand-spawn.yaml). Run on HQ: the registry,
// federation.yaml and the work ledger live there. Exit: 0 spawned (claim seen or not awaited) · 3 spawned, no claim yet ·
// 2 refused (preflight / gate / screen — nothing left open) · 1 failed (a step broke — what this run wrote is undone).
import type { Command } from 'commander';

export function registerHandSpawnCommands(hand: Command): void {
  hand.command('spawn').description('Open one remote hand tab and see it claim a cell: probe → preflight (refuse with one line) → hand folder ⊕ HQ wrapper ⊕ launch → els new --host → gate → registry ⊕ federation.yaml ⊕ lint → first claim')
    .option('--host <host>', 'pin an eligible world-ledger hand host (default: prefer non-gate hosts with low load per core)')
    .requiredOption('--model <word>', 'terra · luna · glm · glm-flash · grok · agy · claude (graphs/policies/hand-spawn.yaml models)')
    .option('--runtime <body>', 'eln · codex · claude · agy (default: the model\'s runtime — terra · luna run on eln; the codex CLI only with --runtime codex)')
    .option('--account <account>', 'codex: team · third · default · auto (lowest live pace first) · claude: default or a named home', undefined)
    .option('--name <seat>', 'the seat name (default: the next free name for the model)')
    .option('--claim-wait <min>', 'minutes to wait for the first claim (0 = do not wait)')
    .option('--hq <ssh>', 'the HQ ssh name the wrapper falls back to (default: the resource registry HQ)')
    .option('--dry-run', 'probe and preflight only — print the plan, open nothing')
    .option('--json')
    .action(async (o: { host?: string; model: string; runtime?: string; account?: string; name?: string; claimWait?: string; hq?: string; dryRun?: boolean; json?: boolean }) => {
      const live = await import('./live.js');
      try {
        const claimWaitMin = o.claimWait === undefined ? undefined : Number(o.claimWait);
        if (claimWaitMin !== undefined && (!Number.isFinite(claimWaitMin) || claimWaitMin < 0)) throw new Error('--claim-wait must be minutes ≥ 0');
        const r = await live.spawnLive({ host: o.host ?? '', model: o.model, ...(o.runtime ? { runtime: o.runtime } : {}), ...(o.account ? { account: o.account } : {}), ...(o.name ? { name: o.name } : {}),
          ...(o.dryRun ? { dryRun: true } : {}), ...(claimWaitMin !== undefined ? { claimWaitMin } : {}), ...(o.hq ? { hq: o.hq } : {}) });
        if (o.json) process.stdout.write(`${JSON.stringify(r)}\n`);
        else if (r.outcome === 'refused') process.stdout.write(r.line + '\n');
        else {
          for (const x of r.refusals) process.stdout.write(`✗ ${x}\n`);
          for (const x of r.notes) process.stdout.write(`· ${x}\n`);
          if (r.outcome === 'dry-run' && r.launch) process.stdout.write(`launch.sh:\n${r.launch}`);
          process.stdout.write(`${r.line}\n`);
        }
        process.exitCode = r.outcome === 'spawned' || r.outcome === 'dry-run' ? 0 : r.outcome === 'spawned-no-claim' ? 3 : r.outcome === 'refused' ? 2 : 1;
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        process.stdout.write(o.json ? `${JSON.stringify({ outcome: 'failed', line: m })}\n` : `failed · ${m}\n`); process.exitCode = 1;
      }
    });
  hand.command('stop').description('Stop one spawned remote hand at its turn boundary: give its open cell back → close the pane → drop the registry row and its federation.yaml declaration')
    .requiredOption('--seat <seat>')
    .option('--now', 'stop even mid-turn (WORKING)')
    .option('--keep-declaration', 'leave federation.yaml as it is')
    .option('--json')
    .action(async (o: { seat: string; now?: boolean; keepDeclaration?: boolean; json?: boolean }) => {
      const k = await import('./index.js');
      const live = await import('./live.js');
      try {
        const r = await live.stopHand({ seat: o.seat, ...(o.now ? { now: true } : {}), ...(o.keepDeclaration ? { keepDeclaration: true } : {}) }, k.loadHandSpawnPolicy(), await live.liveSpawnDeps());
        process.stdout.write(o.json ? `${JSON.stringify(r)}\n` : `${r.line}\n`);
        process.exitCode = r.outcome === 'stopped' ? 0 : r.outcome === 'refused' ? 2 : 1;
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        process.stdout.write(o.json ? `${JSON.stringify({ outcome: 'failed', line: m })}\n` : `failed · ${m}\n`); process.exitCode = 1;
      }
    });
}
