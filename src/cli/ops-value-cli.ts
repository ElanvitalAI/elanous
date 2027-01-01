// OPS-VALUES-LEDGER-DOORS — `eln ops-value …` (rule graphs/policies/ops-values.yaml · kit src/kit/ops-values).
//   set <key> <value> --by <seat> --why "<원문>" [--until 22:00|2h|ISO]   — one audited ledger row (range · sum · whole-file parse)
//   unset <key> --by <seat> --why "…"                                    — back to the YAML default
//   show [--json] · history [key] [--limit n] [--json] · sync             — effective values · audit trail · rebuild the snapshot
// Money set and unset require CROWN or DIRECTOR with a CEO quote.
import { opsClient } from '../kit/ops-values/nexus-client.js';
import type { Command } from 'commander';

const fmt = (v: unknown): string => v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

export function registerOpsValueCommands(program: Command, client = opsClient): void {
  const ov = program.command('ops-value').description('Operating values (hand ceilings · active pool · mix shares …) — the ledger overlay on the YAML default · one audited write door, never a PR');
  const k = () => import('../kit/ops-values/live.js');
  const fail = (e: unknown, code = 1): void => { console.error(`ops-value: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = code; };

  // The controller ships only this resolved policy to the standalone Python worker.
  ov.command('pregate-scratch').description('Resolve the gate worker scratch policy as JSON').action(async () => {
    try { console.log(JSON.stringify(await client().scratch())); } catch (e) { fail(e); }
  });

  ov.command('set <key> <value>').description('Set a registered key (e.g. burst-actuators.yaml#hand_pool.max_hands 40) · out of range / deferred → refused (audit row)')
    .requiredOption('--by <seat>', 'who writes (ops-values.yaml writers)').requiredOption('--why <text>', 'Reason (money requires CROWN or DIRECTOR and CEO «quote»)')
    .option('--until <t>', '22:00 · 2h · 90m · ISO — after it the YAML default applies again; a key marked keep_until_answered stays until a seat answers').option('--ends', 'it may end at --until: no letter before, no waiting for an answer').option('--ref <id>', 'crown / decision id this write follows (else taken from --why)').option('--json')
    .action(async (key: string, value: string, o: { by: string; why: string; until?: string; ends?: boolean; ref?: string; json?: boolean }) => {
      try {
        let untilMs: number | null = null;
        if (o.until !== undefined) {
          untilMs = (await import('../kit/op-phase/index.js')).parseUntil(o.until, new Date());
          if (untilMs === null) { fail(`--until ${o.until} — 22:00 · 2h · 90m · ISO`, 2); return; }
        }
        const r = await client().setOpsValue({ key, value, by: o.by, why: o.why, untilMs, ref: o.ref ?? null, ...(o.ends ? { ends: true } : {}) });
        if (o.json) console.log(JSON.stringify(r));
        else if (r.warning) console.error(r.warning);
        if (!r.ok) { if (!o.json) fail(r.error, 3); else process.exitCode = 3; return; }
        if (!o.json) console.log(`ops-value ${key} = ${fmt(r.value)} (rev ${r.rev} · was ${fmt(r.prev ?? r.yamlDefault)}${r.prev === null ? ' (YAML)' : ''}${untilMs ? ` · until ${new Date(untilMs).toISOString()}` : ''}) · readers see it on their next read`);
      } catch (e) { fail(e, 2); }
    });

  ov.command('unset <key>').description('Drop the ledger value (back to the YAML default)')
    .requiredOption('--by <seat>', 'who writes').requiredOption('--why <text>', 'Reason (money requires CROWN or DIRECTOR and CEO «quote»)').option('--ref <id>', 'crown / decision id this write follows (else taken from --why)').option('--json')
    .action(async (key: string, o: { by: string; why: string; ref?: string; json?: boolean }) => {
      try {
        const r = await client().unsetOpsValue(key, o.by, o.why, o.ref ?? null);
        if (o.json) console.log(JSON.stringify(r));
        else if (r.warning) console.error(r.warning);
        if (!r.ok) { if (!o.json) fail(r.error, 3); else process.exitCode = 3; return; }
        if (!o.json) console.log(`ops-value ${key} → YAML default (rev ${r.rev} · was ${fmt(r.prev)})`);
      } catch (e) { fail(e, 2); }
    });

  ov.command('show').description('Every registered value: YAML default · ledger · effective · source ⊕ ledger rev · snapshot check · reader revs per host').option('--json')
    .action(async (o: { json?: boolean }) => {
      try {
        const { latestHandSupply, supplyLine } = await import('../kit/resource-facts/active-pool-dynamic.js');
        const s = { ...await client().showRows(async () => (await k()).showRows()), handSupply: latestHandSupply() };
        if (s.error) process.exitCode = 1;
        if (!o.json) console.log(supplyLine(s.handSupply));
        if (o.json) { console.log(JSON.stringify(s)); return; }
        const L = [`Operating values (graphs/policies/ops-values.yaml + ops-values/ · ledger rev ${s.resolved.rev} · source ${s.resolved.source} · snapshot ${s.snapshot})`];
        if (s.error) L.push(`⚠ registry: ${s.error}`);
        for (const r of s.rows) L.push(`  ${r.key}  ${fmt(r.effective)}  [${r.source}${r.ledger ? ` rev ${r.ledger.rev} · ${r.ledger.by} · «${r.ledger.why.slice(0, 60)}»${r.ledger.until ? ` · ~${r.ledger.until}` : ''}${r.source === 'expired' ? ` · was ${fmt(r.ledger.value)}, went back to the default at ${r.ledger.until}` : ''}` : ''}]  (YAML ${fmt(r.yamlDefault)})`);
        const hosts = Object.entries(s.readers);
        if (hosts.length) {
          L.push('Reader revisions by host (lag = ledger revision − reader revision)');
          for (const [h, files] of hosts) L.push(`  ${h}: ${Object.entries(files).map(([f, v]) => `${f} rev ${v.rev}${s.resolved.rev > v.rev ? ` ⚠ lag ${s.resolved.rev - v.rev}` : ''}`).join(' · ')}`);
        }
        console.log(L.join('\n'));
      } catch (e) { fail(e); }
    });

  ov.command('history [key]').description('The audit trail (set · unset · rejected) newest first').option('--limit <n>', 'rows', '30').option('--json')
    .action(async (key: string | undefined, o: { limit: string; json?: boolean }) => {
      try {
        const rows = await client().history(key, Math.max(1, Number(o.limit) || 30));
        if (o.json) { console.log(JSON.stringify(rows)); return; }
        if (!rows.length) { console.log('ops-value: no ledger rows yet'); return; }
        for (const r of rows) console.log(`#${r.seq} ${r.at} ${r.type.padEnd(8)} ${r.key} ${fmt(r.before ?? r.prev)} → ${fmt(r.type === 'unset' ? r.after : r.value)} · ${r.by} «${r.why.slice(0, 80)}»${r.ref ? ` [${r.ref}]` : ''}${r.until ? ` ~${r.until}` : ''}${r.error ? ` ✗ ${r.error}` : ''}`);
      } catch (e) { fail(e); }
    });

  ov.command('sync').description('Rebuild the derived snapshot from the ledger (readers read the ledger itself)')
    .action(async () => {
      try { const r = await client().syncSnapshot(); console.log(`ops-value snapshot: rev ${r.rev} · ${r.values} value(s)`); } catch (e) { fail(e); }
    });
}
