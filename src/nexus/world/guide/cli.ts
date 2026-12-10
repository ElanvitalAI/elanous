// NEXUS · world guide CLI — `eln world guide [--kind] | refresh | history` ⊕ `eln signal owners|post|ls|respond`
// (WORLD-GUIDE-VIA-NEXUS ⊕ LOOP-V5-RECEPTOR-AUTOWIRE). Reads go through the nexus world ledger (./store.ts); the guide write is
// the guardian's signed refresh (./live.ts); signals ride the shared incident ledger (./signals.ts). User-facing text = English.
import type { Command } from 'commander';
import { isSignalKind, receptorLine, resolveAll, RESPONSE_OF, SIGNAL_KINDS, type SignalKind } from './model.js';

export interface GuideCliDeps {
  readonly out?: (line: string) => void;
  readonly setExitCode?: (code: number) => void;
  readonly stateRoot?: string;
  readonly now?: () => Date;
}

async function rootOf(deps: GuideCliDeps): Promise<string> {
  if (deps.stateRoot) return deps.stateRoot;
  const { elanousStateRoot } = await import('../../../autopilot/state-paths.js');
  return elanousStateRoot();
}
function kindsOf(raw: unknown): SignalKind[] | string {
  if (raw === undefined) return [...SIGNAL_KINDS];
  const ks = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  const bad = ks.filter(k => !isSignalKind(k));
  return bad.length ? `unknown signal kind ${bad.join(',')} (kinds: ${SIGNAL_KINDS.join('|')})` : ks as SignalKind[];
}

/** The receptor table of the latest guide (shared by `world guide` and `signal owners`). */
async function printOwners(deps: GuideCliDeps, o: { kind?: string; json?: boolean; parent?: string }): Promise<void> {
  const out = deps.out ?? ((l: string) => console.log(l));
  const fail = (m: string): void => { out(m); (deps.setExitCode ?? (c => { process.exitCode = c; }))(1); };
  const kinds = kindsOf(o.kind);
  if (typeof kinds === 'string') return fail(kinds);
  const { GuideStore } = await import('./store.js');
  const store = new GuideStore(await rootOf(deps), deps.now);
  try {
    const g = store.latest();
    if (!g) return fail('No world guide in the nexus yet — the guardian writes it: eln world guide refresh');
    const rows = resolveAll(g.model, kinds, { parent: o.parent ?? null });
    if (o.json) { out(JSON.stringify({ version: g.version, adapter: g.adapter, ageMin: g.ageMin, sourceHash: g.sourceHash, coordinator: g.model.coordinator, receptors: rows }, null, 2)); return; }
    out(`World guide v${g.version} · ${g.adapter} · age ${g.ageMin} min · sources ${g.sourceHash.slice(0, 12)} · coordinator ${g.model.coordinator}`);
    for (const r of rows) out(`  ${receptorLine(r)}`);
    const gaps = rows.filter(r => r.gap).length;
    if (gaps) out(`  ${gaps} signal kind(s) have no owner — a comm-gap incident opens when an Elan posts one (the signal is held, not lost)`);
  } finally { store.close(); }
}

export function registerWorldGuideCommands(world: Command, deps: GuideCliDeps = {}): void {
  const out = deps.out ?? ((l: string) => console.log(l));
  const setExitCode = deps.setExitCode ?? ((c: number) => { process.exitCode = c; });
  const model = world.command('model').description('Federation organization graph').option('--json', 'Full graph and evidence')
    .action(async (o: { json?: boolean }) => {
      const { readOrganizationModel, organizationSummary } = await import('./organization.js');
      const root = await rootOf(deps);
      const now = deps.now?.() ?? new Date();
      out(o.json ? JSON.stringify(readOrganizationModel(root, now), null, 2) : organizationSummary(root, now));
    });
  model.command('query <from> <to>').description('Find the shortest directed dependency path between actors')
    .option('--json', 'Path with edge kinds and YAML sources')
    .action(async (from: string, to: string, o: { json?: boolean }) => {
      const { readOrganizationModel, dependencyPath } = await import('./organization.js');
      const graph = readOrganizationModel(await rootOf(deps), deps.now?.() ?? new Date());
      const path = dependencyPath(graph, from, to);
      const error = path ? null : `No dependency path from ${from} to ${to}`;
      if (error) setExitCode(1);
      const line = path?.reduce((line, edge) => `${line} -[${edge.kind}]-> ${edge.to}`, from.toUpperCase());
      out(o.json || model.opts<{ json?: boolean }>().json ? JSON.stringify({ asOf: graph.asOf, path, error }) : error ?? line!);
    });
  const guide = world.command('guide').description('World guide — the normalized world model an Elan reads at wake (owners · subscribers · capsules · limits)')
    .option('--kind <kinds>', `signal kinds, comma-separated (${SIGNAL_KINDS.join('|')})`)
    .option('--parent <address>', "the Elan's parent (resolves result.done)")
    .option('--json', 'JSON output')
    .action(async (o: { kind?: string; json?: boolean; parent?: string }) => printOwners(deps, o));
  guide.command('refresh').description('Guardian only: rebuild the world model from this environment\'s sources and write a new version when they changed')
    .option('--adapter <name>', 'source adapter (federation|single-pc)', 'federation')
    .option('--single-pc-file <path>', 'single-pc source YAML (default <stateRoot>/world-guide.single-pc.yaml)')
    .option('--dry-run', 'build and report, write nothing')
    .action(async (o: { adapter: string; dryRun?: boolean; singlePcFile?: string }) => {
      if (o.adapter !== 'federation' && o.adapter !== 'single-pc') { out(`Unknown adapter ${o.adapter} (federation|single-pc)`); setExitCode(1); return; }
      const { refreshWorldGuide } = await import('./live.js');
      const r = refreshWorldGuide(await rootOf(deps), { adapter: o.adapter, dryRun: !!o.dryRun, ...(deps.now ? { now: deps.now } : {}), ...(o.singlePcFile ? { singlePcFile: o.singlePcFile } : {}) });
      out(r.line);
      if (!r.ok) setExitCode(1);
    });
  guide.command('history').description('World guide versions (newest first)').option('--json')
    .action(async (o: { json?: boolean }) => {
      const { GuideStore } = await import('./store.js');
      const s = new GuideStore(await rootOf(deps), deps.now);
      try { const h = s.history(); if (o.json) out(JSON.stringify(h, null, 2)); else for (const r of h) out(`v${r.version} ${r.at} ${r.adapter} ${r.sourceHash.slice(0, 12)}`); }
      finally { s.close(); }
    });
}

export function registerSignalCommands(program: Command, deps: GuideCliDeps = {}): void {
  const out = deps.out ?? ((l: string) => console.log(l));
  const setExitCode = deps.setExitCode ?? ((c: number) => { process.exitCode = c; });
  const now = (): Date => (deps.now ? deps.now() : new Date());
  const sig = program.command('signal').description('Elan signals — post a need · status · result to the shared board; the owner comes from the world guide');
  sig.command('owners').description('Who owns and who hears each signal kind (resolved from the world guide in the nexus)')
    .option('--kind <kinds>', 'signal kinds, comma-separated').option('--parent <address>').option('--json')
    .action(async (o: { kind?: string; json?: boolean; parent?: string }) => printOwners(deps, o));
  sig.command('post <kind> <detail>').description('Post a signal as an Elan (the receiver is resolved, never named)')
    .requiredOption('--elan <address>', 'the posting Elan instance')
    .option('--parent <address>', "the Elan's parent (owner of result.done)")
    .option('--ref <ref>', 'idempotency ref (same kind ⊕ Elan ⊕ ref while open = merged)')
    .option('--severity <P0|P1|P2>')
    .option('--json')
    .action(async (kind: string, detail: string, o: { elan: string; parent?: string; ref?: string; severity?: string; json?: boolean }) => {
      if (!isSignalKind(kind)) { out(`Unknown signal kind ${kind} (kinds: ${SIGNAL_KINDS.join('|')})`); setExitCode(1); return; }
      const { nexusElanSignalPort } = await import('./live.js');
      const port = nexusElanSignalPort(await rootOf(deps), o.elan, deps.now ? { now: deps.now } : {});
      const r = port.post({ kind, detail, ...(o.parent ? { parent: o.parent } : {}), ...(o.ref ? { ref: o.ref } : {}), ...(o.severity ? { severity: o.severity } : {}) });
      if (o.json) out(JSON.stringify(r, null, 2));
      else out(r.outcome === 'refused' ? `Refused: ${r.error}` : r.outcome === 'held'
        ? `Held ${r.key} — no owner for ${kind}; comm-gap incident ${r.receptor.gap?.key} ${r.gap} (owner ${r.receptor.gap?.coordinator})`
        : `${r.outcome === 'merged' ? 'Merged into' : 'Posted'} ${r.key} → owner ${r.receptor.owner}${r.receptor.subscribers.length ? ` · heard by ${r.receptor.subscribers.join(',')}` : ''}`);
      if (r.outcome === 'refused') setExitCode(1);
    });
  sig.command('ls').description('Signals on the board').option('--owner <address>').option('--elan <address>')
    .option('--state <state>', 'open|held|answered').option('--kind <kind>').option('--json')
    .action(async (o: { owner?: string; elan?: string; state?: string; kind?: string; json?: boolean }) => {
      const { liveSignalBoardIo } = await import('./live.js');
      const { listSignals } = await import('./signals.js');
      const io = liveSignalBoardIo(await rootOf(deps), 'ELAN-SIGNALS');
      if (!io) { out('Signal board unavailable (incident policy unreadable)'); setExitCode(1); return; }
      const st = o.state === 'open' || o.state === 'held' || o.state === 'answered' ? o.state : undefined;
      const rows = listSignals(io, { ...(o.owner ? { owner: o.owner.toUpperCase() } : {}), ...(o.elan ? { elan: o.elan } : {}), ...(st ? { state: st } : {}),
        ...(o.kind && isSignalKind(o.kind) ? { kind: o.kind } : {}) });
      if (o.json) { out(JSON.stringify(rows, null, 2)); return; }
      if (!rows.length) { out('No signals.'); return; }
      for (const r of rows) out(`${r.state.padEnd(8)} ${r.key} → ${r.owner}${r.response ? ` · ${r.response.verb} by ${r.response.by}` : ''} · ${r.detail.slice(0, 100)}`);
    });
  sig.command('respond <key> <verb> <detail>').description(`Answer a signal as its owner (verbs: ${Object.entries(RESPONSE_OF).map(([k, v]) => `${k}→${v.join('/')}`).join(' · ')})`)
    .requiredOption('--by <address>', 'the answering receptor (the owner)')
    .action(async (key: string, verb: string, detail: string, o: { by: string }) => {
      const { liveSignalBoardIo } = await import('./live.js');
      const { respondSignal } = await import('./signals.js');
      const io = liveSignalBoardIo(await rootOf(deps), o.by.toUpperCase());
      if (!io) { out('Signal board unavailable'); setExitCode(1); return; }
      const r = respondSignal(io, key, { by: o.by.toUpperCase(), verb, detail }, now());
      if (r.error || !r.row) { out(`Refused: ${r.error ?? 'unknown'}`); setExitCode(1); return; }
      out(`Answered ${key}: ${verb}`);
    });
}
