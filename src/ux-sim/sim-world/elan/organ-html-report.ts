// SIM-WORLD elan · ORGAN-HTML-REPORT — an agent team (organ) writes its HTML report itself, the captain checks the page's numbers
// against the source workbook, and the chat's run card gets an html artifact (OrganRunCard → HtmlArtifactCard).
//   S: the chat renders an organ's .html artifact inline, but no organ wrote one — a page people liked was hand-built after a run.
//   The fictional pack here («sample-team-report» · a team's task sheet → one-page report) is written into an EMPTY universe and
//   installed through the real installer — a user-scope pack kept outside the repo, carrying no code: its graph uses the built-in
//   `handler:organ-html-report` only.
//   GREEN: the page-writer member runs the pack graph through the live graph body (liveGraphBody → runHarnessBody → the graph
//     runner) → <team.page> envelope ⊕ page.html (every number from the upstream artifacts · marked data-fact) → the captain's
//     real aggregate reads the sheet's Totals cells and the page's marks → check «page numbers = sheet» passes → package-ok →
//     the organ event store registers the artifact → the shelf view the run card lists has preview «html» and a file.
//   RED (two edges): ① the delivered page edited after writing (one marked number) → the check fails, the owner role is asked to
//     redo it (reassign) · ② the sheet's envelope claims a count its own cells do not hold → the page shows the claim → the check
//     reads the cells and fails.
// Faked boundary: the tally member's body (its sheet is written here as that member's artifact). The installer, the organ loader,
// the live graph body, the graph runner, the built-in handler, the aggregate and the event store/ledger are real. No shadow mode.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import { elanEvents } from '../../../kit/elan-organ/events.js';
import { runArtifacts } from '../../../kit/elan-organ/live-wiring.js';
import { installedOrganPacks } from '../../../kit/elan-organ/organ-packs.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { liveGraphBody } from '../../../loop-agent/v5/elan-cli.js';
import type { ElanWorld } from '../../../loop-agent/v5/world.js';
import type { ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PLUGIN = 'sample-team-report';
type Outcome = { ok: boolean; reason?: string; observed: Record<string, unknown> };

const ORGAN = `apiVersion: elanous/elan-organ@1
id: sample-team-report
title: Sample team report
goal: One team sheet, one checked HTML page
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: "Convene" }
  - { role: doctor, kind: resident, agent: run-doctor, duty: "Recover a failed member" }
  - { role: tally, kind: task, template: page-writer, isolation: none, max: $policies.one, brain: brain-base, duty: "Tally the team sheet" }
  - { role: page-writer, kind: task, after: [tally], template: page-writer, isolation: none, max: $policies.one, brain: brain-base, duty: "Write the HTML page from the tally" }
form: { source: unit-list, units_at_least: $policies.one, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, tally, doctor] }
verbs: [{ verb: make }, { verb: verify }]
supervisor: { ref: captain, arg: { max_edits: $policies.one, allowed_kinds: [agent], authority: [repair] } }
signals: { topics: [organ.formed, organ.artifact, organ.aggregate, organ.dissolved], subscribers: [convener, doctor, tally, page-writer] }
package:
  package:
    id: team-package
    title: Team package
    parts:
      - { role: tally, artifact: tally.sheet, required: true, cells: { sheet: Items, key: ID, row: Totals, facts: { items: Items, late: Late, budget: Budget } } }
      - { role: tally, artifact: tally.rows, required: true }
      - { role: page-writer, artifact: team.page, required: true, html: { facts: { items: items, late: late, budget: budget } } }
  checks:
    - { id: page-numbers, label: "HTML page exists · numbers = sheet", left: team.page, op: eq, right: tally.sheet, each: [items, late, budget], owner: page-writer }
  conflict: { site: elan.organ.aggregate-conflict, max_reassign: $policies.one, repair_owner: true }
sign_off: { wait_min: $policies.wait_min }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }]
  organs: { organ_backlog: [split] }
policies: { priority: 3, one: 1, zero: 0, window_min: 1440, idle_min: 60, runs: 6, wall_min: 60, fresh_min: 30, wait_min: 30 }
`;

const GRAPH = `graph_id: team-page
version: 1
supervisors:
  - { ref: 'loop:run-doctor@1', role: primary, scope: run, authority: [repair, hitl] }
entry_node: page
terminal_nodes: [done, failed]
nodes:
  - node_id: page
    kind: gate
    recipe: 'handler:organ-html-report'
    max_visits: 1
    input:
      roles: [page-writer]
      template: templates/page.html
      artifact: team.page
      path: page.html
      title: Team report
      data: { sheet: { facts: tally.sheet }, rows: { json: tally.rows }, title: { value: "Fictional team" } }
      labels: { open: Open, late: Late }
      narrative: { node: narrate, max_chars: 400 }
      facts: { items: items, late: late, budget: budget }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: page, on: outcome, map: { ok: done, fail: failed } }
`;

const TEMPLATE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{{title}}</title></head><body>
<p class="tag">Fictional data</p>
<h1>{{title}}</h1>
<p>{{#if narrative.summary}}{{narrative.summary}}{{else}}{{num sheet.items}} items, {{num sheet.late}} late.{{/if}}</p>
<div class="kpi"><b data-fact="items">{{num sheet.items}}</b> items · <b data-fact="late">{{num sheet.late}}</b> late · budget <b data-fact="budget">{{num sheet.budget}}</b> · spent {{pct sheet.spent sheet.budget}}%</div>
<table>{{#each rows}}<tr><td>{{@number}}</td><td>{{ID}}</td><td>{{label state}}</td><td style="width:{{pct Budget sheet.budget}}%">{{num Budget}}</td></tr>{{else}}<tr><td>No items</td></tr>{{/each}}
<tr><td colspan="2">Total</td><td data-fact="late">{{num sheet.late}}</td><td data-fact="budget">{{num sheet.budget}}</td></tr></table>
</body></html>
`;

function writePack(dir: string): string {
  const pack = join(dir, PLUGIN);
  const organs = join(pack, 'graphs', 'loop-agents', '_organs', PLUGIN);
  mkdirSync(organs, { recursive: true });
  writeFileSync(join(organs, 'organ.yaml'), ORGAN);
  // a department template (the shared elan.life body · no template code) — the research-brief writer's, renamed
  cpSync(join(REPO, 'plugins/research-brief/graphs/loop-agents/_templates/report-writer'), join(pack, 'graphs/loop-agents/_templates/page-writer'), { recursive: true });
  const agent = join(pack, 'graphs/loop-agents/_templates/page-writer/agent.yaml');
  writeFileSync(agent, readFileSync(agent, 'utf8').replace(/name: report-writer/u, 'name: page-writer').replace(/agent: report-writer/u, 'agent: page-writer')
    .replace(/id: report-writer/u, 'id: page-writer').replace(/address: REPORT-WRITER/u, 'address: PAGE-WRITER'));
  writeFileSync(join(pack, 'graphs', 'team-page.yaml'), GRAPH);
  mkdirSync(join(pack, 'templates'));
  writeFileSync(join(pack, 'templates', 'page.html'), TEMPLATE);
  writeFileSync(join(pack, 'plugin.yaml'), `apiVersion: elanous.dev/plugin/v2\nid: ${PLUGIN}\nname: Sample team report\nversion: 0.1.0\ndescription: One team sheet, one checked HTML page\norgan: graphs/loop-agents/_organs/${PLUGIN}/organ.yaml\ntrust: builtin\ncapabilities: [proc:elanous]\n`);
  writeFileSync(join(pack, 'plugin.json'), compilePluginYaml(pack));
  return pack;
}

const ROWS = [
  { ID: 'T-1', state: 'open', Budget: 1200, Spent: 300 },
  { ID: 'T-2', state: 'late', Budget: 800, Spent: 650 },
  { ID: 'T-3', state: 'late', Budget: 2500.5, Spent: 900 },
];

/** The tally member's artifacts (its body is the faked boundary): the sheet with a Totals row · the rows JSON. `claim` overrides
 *  the envelope's facts (a producer whose claim differs from its own cells). */
function tally(dir: string, claim: Record<string, number> = {}): ArtifactEnvelope[] {
  const out = join(dir, 'tally', 'bodies', 'b1', 'artifacts'); mkdirSync(out, { recursive: true });
  const totals = { items: ROWS.length, late: ROWS.filter(r => r.state === 'late').length, budget: ROWS.reduce((t, r) => t + r.Budget, 0), spent: ROWS.reduce((t, r) => t + r.Spent, 0) };
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([...ROWS, { ID: 'Totals', Items: totals.items, Late: totals.late, Budget: totals.budget }]), 'Items');
  writeFileSync(join(out, 'sheet.xlsx'), XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
  writeFileSync(join(out, 'rows.json'), JSON.stringify(ROWS));
  const env = (id: string, path: string, kind: ArtifactEnvelope['kind'], facts: ArtifactEnvelope['facts']): ArtifactEnvelope =>
    ({ apiVersion: 'elanous/elan-artifact@1', id, kind, title: id, path: join(out, path), producedBy: { elan: 'elan-tally', template: 'page-writer', role: 'tally' }, version: 1, facts });
  return [env('tally.sheet', 'sheet.xlsx', 'sheet', { ...totals, ...claim }), env('tally.rows', 'rows.json', 'doc', {})];
}

async function writePage(root: string, project: string, upstream: ArtifactEnvelope[], attempt: number) {
  const runDir = join(root, `page-writer-${attempt}`);
  const body = liveGraphBody(root, project, 'page-writer', { role: 'page-writer', upstream: upstream.map(a => ({ id: a.id, path: a.path, facts: a.facts })) } as never, PLUGIN);
  const r = await body({ elan: `elan-page-${attempt}`, unit: 'page', ask: 'Write the team page', graph: 'plugin:team-page',
    world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld, workdir: { runDir } as ElanWorkdirContract, attempt });
  return { r, runDir, artifacts: runArtifacts(runDir) };
}

export async function organHtmlReport(universeRoot = tmpdir()): Promise<Outcome> {
  const dir = mkdtempSync(join(universeRoot, 'organ-html-'));
  const observed: Record<string, unknown> = {};
  try {
    const root = join(dir, 'state'); const project = join(dir, 'project');
    mkdirSync(root, { recursive: true }); mkdirSync(project, { recursive: true });
    const installed = await installPlugin(writePack(join(dir, 'src')), { root, yes: true, cwd: REPO });
    const organ = loadOrgans(REPO, shippedVerbCatalog().catalog, installedOrganPacks(root)).find(o => o.name === PLUGIN);
    observed.organ = organ ? { source: organ.source, errors: organ.errors } : null;
    if (!organ?.spec?.package) return { ok: false, reason: `pack organ did not load: ${organ?.errors.join(' · ') ?? 'absent'}`, observed };
    const spec = organ.spec.package;
    observed.installed = installed.name;

    // GREEN — the member writes the page through the pack graph
    const upstream = tally(join(dir, 'green'));
    const green = await writePage(root, project, upstream, 1);
    const page = green.artifacts.find(a => a.id === 'team.page');
    observed.green = { ok: green.r.ok, outcome: green.r.outcome, path: green.r.path, summary: green.r.summary, artifacts: green.artifacts.map(a => a.id) };
    if (!page) return { ok: false, reason: 'the member wrote no team.page artifact', observed };
    const html = readFileSync(page.path, 'utf8');
    observed.page = { path: page.path.slice(page.path.lastIndexOf('/') + 1), kind: page.kind, facts: page.facts, bytes: html.length };
    const agg = await runAggregate({ spec, parts: { tally: upstream, 'page-writer': green.artifacts }, root: join(dir, 'agg'), runId: 'green' });
    observed.greenAggregate = { outcome: agg.outcome, checks: agg.checks };
    const shown = ['4,500.5', 'Fictional data', '<td>1</td><td>T-1</td><td>Open</td>', 'width:55.6%', '3 items, 2 late.', 'spent 41.1%'];
    const missingText = shown.filter(s => !html.includes(s));
    if (missingText.length) return { ok: false, reason: `page text missing ${missingText.join(' | ')}`, observed };
    if (agg.outcome !== 'package-ok' || agg.checks.length !== 1 || !agg.checks[0]!.ok) return { ok: false, reason: 'the page check did not pass', observed };

    // the chat's run card lists the organ's shelf: the page is an html preview with a file (→ HtmlArtifactCard)
    const policy = workCanvasPolicy();
    const ledger = createArtifactsLedger(join(dir, 'shelf'), policy);
    const store = createOrganEventStore({ dir: join(dir, 'organs'), policy, ledger });
    const lines = elanEvents(green.artifacts.map(a => ({ kind: 'artifact' as const, slot: 'page-writer-1', role: 'page-writer', node: 'page', artifact: a })),
      { spec: organ.spec, gen: 1, at: '2026-12-09T00:00:00.000Z', seq0: 0 });
    const appended = store.append('sample-team-report-1', lines, { root: green.runDir });
    const view = ledger.list({ organ: 'sample-team-report-1' }).find(v => v.ref === 'team.page');
    observed.card = { appended, view: view ? { preview: view.preview, hasFile: view.hasFile, ext: view.ext, kind: view.kind } : null };
    if (view?.preview !== 'html' || !view.hasFile) return { ok: false, reason: 'the shelf does not offer the page as an html artifact with a file', observed };

    // RED ① — the delivered page edited after writing: the captain reads the page, not the envelope
    writeFileSync(page.path, html.replace('<b data-fact="items">3</b>', '<b data-fact="items">4</b>'));
    const edited = await runAggregate({ spec, parts: { tally: upstream, 'page-writer': green.artifacts }, root: join(dir, 'agg'), runId: 'edited' });
    observed.edited = { outcome: edited.outcome, checks: edited.checks, reassign: edited.reassign };
    if (edited.outcome !== 'reassign' || edited.reassign?.role !== 'page-writer' || !edited.checks[0]?.detail.includes('items 4 eq 3'))
      return { ok: false, reason: 'an edited page number was not caught', observed };

    // RED ② — the sheet's envelope claims 4 items, its cells hold 3: the page shows the claim, the check reads the cells
    const lying = tally(join(dir, 'lying'), { items: 4 });
    const second = await writePage(root, project, lying, 2);
    const claimed = await runAggregate({ spec, parts: { tally: lying, 'page-writer': second.artifacts }, root: join(dir, 'agg'), runId: 'claimed' });
    observed.claimed = { outcome: claimed.outcome, checks: claimed.checks };
    if (claimed.outcome !== 'reassign' || !claimed.checks[0]?.detail.includes('items 4 eq 3'))
      return { ok: false, reason: 'a page built on a claim that differs from the sheet cells passed', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
