// `eln loop index` — build the supervisor redundancy snapshot and print / write its report (kit/supervisor-index · READ-ONLY).
import type { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function registerIndexCommand(loop: Command): void {
  loop.command('index').description('Supervisor redundancy index (RDB ⊕ BM25 ⊕ vector ⊕ ontology): duplicate clusters · commonization families · stage copies · dead units — read-only')
    .option('--db <path>', 'Snapshot DB to write (default <state root>/cache/supervisor-index.db)')
    .option('--repo <dir>', 'Repository root', resolve(import.meta.dir, '../../..'))
    .option('--seat-state <dir>', 'Seat-state root (ops scripts)', join(homedir(), 'elanous-hq', 'seat-state'))
    .option('--state-root <dir>', 'State root (trigger registry · agent case ledgers) — default the instance state root')
    .option('--md <file>', 'Write the markdown report here').option('--top <n>', 'Rows per table', '10').option('--json', 'Print the analysis as JSON')
    .action(async (o: { db?: string; repo: string; seatState: string; stateRoot?: string; md?: string; top: string; json?: boolean }) => {
      const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
      const stateRoot = o.stateRoot ?? elanousStateRoot();
      const dbPath = o.db ?? join(stateRoot, 'cache', 'supervisor-index.db');
      const { analyze, collectStageCopies, collectUnits, loadOntology, renderReport, writeIndex } = await import('./index.js');
      const onto = loadOntology();
      let crontab = '';
      try { crontab = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* no crontab */ }
      const { units, scriptText } = await collectUnits({ repoRoot: o.repo, seatStateRoot: o.seatState, stateRoot, crontab, launchdDir: join(homedir(), 'Library', 'LaunchAgents') }, onto);
      mkdirSync(dirname(dbPath), { recursive: true });
      const db = writeIndex(dbPath, units, onto, collectStageCopies(o.repo, onto));
      try {
        const srcText = (['src/loop-agent', 'src/kit', 'src/guardian-agent', 'src/judge-butler', 'src/land-steward'] as const)
          .flatMap(d => [...new Bun.Glob('**/*.ts').scanSync(join(o.repo, d))].filter(f => !f.endsWith('.test.ts')).map(f => readFileSync(join(o.repo, d, f), 'utf8'))).join('\n');
        const a = await analyze(db, { codeText: scriptText + crontab, srcText });
        const meta = { db: dbPath, at: new Date().toISOString(), top: Number(o.top) || 10 };
        // --md = the generated map (every cluster · every stage copy · every unit row) — hand-written judgement lives elsewhere
        if (o.md) { mkdirSync(dirname(o.md), { recursive: true }); writeFileSync(o.md, renderReport(a, { ...meta, rows: true })); }
        console.log(o.json ? JSON.stringify(a, null, 2) : renderReport(a, meta));
      } finally { db.close(); }
    });
}

/** `eln loop owners` — KPI-OWNERS: unowned KPIs · KPIs with two owners · detectors nobody owns · detect→act ratio (read-only). */
export function registerOwnersCommand(loop: Command): void {
  loop.command('owners').description('Accountability: KPIs without an owner supervisor · KPIs with two · detectors nobody owns · detect→act ratio · throughput lever owners (read-only)')
    .option('--repo <dir>', 'Repository root', resolve(import.meta.dir, '../../..'))
    .option('--state-root <dir>', 'State root (case ledger) — default the instance state root')
    .option('--window-h <n>', 'Detect→act window (hours)', '24').option('--json', 'Print JSON')
    .action(async (o: { repo: string; stateRoot?: string; windowH: string; json?: boolean }) => {
      const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
      const { accountability, detectActRatio, leverOwnerRows, loopMembership, ownerLabels, ownersLine, readAgents } = await import('./owners.js');
      const { loadOrgMap } = await import('../../org/org-map.js');
      const { LEVERS } = await import('../../loops/throughput-controller.js');
      const { parseTopBlockerPolicy } = await import('../top-blocker/index.js');
      const a = accountability(o.repo);
      // LOOP-AGENT-SPACE: which els space each loop agent is a member of (agent.yaml `space:` · else its L0 seat's space)
      const members = loopMembership(readAgents(o.repo), loadOrgMap().org);
      const r = detectActRatio(o.stateRoot ?? elanousStateRoot(), new Date(), Number(o.windowH) || 24);
      let blockerOwners: Record<string, string> = {};
      try {
        const policy = parseTopBlockerPolicy(readFileSync(join(o.repo, 'graphs', 'policies', 'op-world.yaml'), 'utf8'));
        blockerOwners = Object.fromEntries(Object.entries(policy.kinds).flatMap(([kind, { owner }]) => owner ? [[kind, owner] as const] : []));
      } catch { /* unreadable → «-» */ }
      if (o.json) { console.log(JSON.stringify({ ...a, members, detectAct: r, levers: Object.fromEntries(Object.entries(LEVERS).map(([k, l]) => [k, { id: l.id, owner: l.owner, topBlockerOwner: blockerOwners[k] ?? null }])) }, null, 2)); return; }
      const label = ownerLabels(readAgents(o.repo));
      console.log(ownersLine(a, r));
      for (const k of a.kpis) console.log(`kpi\t${k.kpi}\t${k.owners.map(label).join(',') || '—'}\t${k.declaredBy.join(',')}`);
      for (const d of a.detectors) console.log(`detector\t${d.graph}\t${d.owner ? label(d.owner) : '—'}\t${d.ok ? 'ok' : 'UNOWNED'}\t${d.why}`);
      for (const line of leverOwnerRows(LEVERS, blockerOwners)) console.log(line);
      for (const m of members) console.log(`member\t${m.space}\t${label(m.id)}\t${m.declared ? 'space:' : `L0 ${m.l0}`}`);
    });
}
