import type { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { liveListing, loadPolicy, readDeclaration } from './federation-command-inputs.js';

export function registerFederationExport(fed: Command): void {
  fed.command('export').description('Write a federation.yaml draft from the live world (els ls · loop agents) — what the declaration already says wins · no secrets')
    .option('--file <path>', 'the declaration to start from (default: the federation.yaml els reads)')
    .option('--out <path>', 'write here instead of stdout (never the live declaration — review it, then copy)')
    .action(async (opts: { file?: string; out?: string }) => {
      try {
        const decl = readDeclaration(opts.file);
        if (opts.out && decl.path && resolve(opts.out) === resolve(decl.path)) throw new Error('--out is the live declaration — write a draft elsewhere and review it');
        const listing = await liveListing();
        const { loopRowsForListing } = await import('../els/federation-client.js');
        const rows = await loopRowsForListing(listing as { panes?: unknown[]; workspaces?: unknown[] });
        const { liveSeatRoles } = await import('../kit/seat-area/index.js');
        const roles = liveSeatRoles().policy;
        const { federationExportYaml } = await import('../federation/export.js');
        const text = federationExportYaml({
          base: decl.raw ?? null, hosts: listing.hosts ?? [], workspaces: listing.workspaces ?? [], panes: listing.panes ?? [],
          loops: 'loops' in rows ? rows.loops as { agent: string; address: string; workspace: string; viewTab: string | null }[] : [],
          ...(roles.hands && roles.naming ? { hands: { home: roles.hands.homeWorkspace, prefix: roles.naming.hand.prefix } } : {}),
          services: loadPolicy().servicesSeed, home: homedir(), rnrDuties: rnrDuties(), now: new Date().toISOString(),
        }, `federation.yaml draft · eln federation export · ${new Date().toISOString()}\nfrom: ${decl.path ?? '(no declaration)'} ⊕ els ls ⊕ graphs/loop-agents — review, then copy over the live declaration\napply: eln federation lint && eln federation up --dry-run && eln federation up`);
        if (opts.out) { mkdirSync(dirname(opts.out), { recursive: true }); writeFileSync(opts.out, text); console.log(`federation export → ${opts.out}`); }
        else process.stdout.write(text);
      } catch (e) { console.error(`federation export: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}

/** RNR-MAP-ONE-SOURCE: org duty → the A of the R&R domain that names it (export fills an undeclared duty from here). */
function rnrDuties(): Record<string, string> {
  const k = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
  const map = k.loadLiaisonMap();
  const out: Record<string, string> = {};
  for (const d of map?.rnr.domains.values() ?? []) if (d.duty && d.A.length === 1 && out[d.duty] === undefined) out[d.duty] = d.A[0]!;
  return out;
}
