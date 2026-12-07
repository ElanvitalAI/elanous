// SIM-WORLD elan · ELAN-ORGAN-PLUGIN-PACK — an organ is a plugin pack (대표 12-04 07:53 «연합 형상을 플러그인으로»).
//   ELAN-ORGAN-FROM-PLUGIN: an EMPTY test universe does not know research-brief (the repo does not ship it) → the real installer
//     (`installPlugin`, the door of `eln plugin add plugins/research-brief --yes`) lays the pack out → loadOrgans lists it with
//     source plugin:research-brief, its two department templates resolve from the pack → the live organ driver runs it: two
//     Elans deliver their envelopes, the captain's real aggregate checks the headline, the owner approves the card → delivered ·
//     removePlugin takes it away (loadOrgans no longer lists it).
//   ELAN-ORGAN-PLUGIN-SHADOW: a pack that names an organ the repo ships is listed as shadowed and never loaded.
// Faked boundaries only: each Elan's run (its body and brain) and the owner's answer. The installer, the plugin manifest compile,
// the organ loader, the spec lint, the organ tick and the aggregate are real.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installPlugin, removePlugin } from '../../../plugins/install/plugin-install.js';
import { compilePluginYaml } from '../../../plugins/core/plugin-yaml.js';
import { shippedVerbCatalog } from '../../../graph-runner/verb-catalog.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { driveLiveOrgan, type LiveElanEnd, type LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import { installedOrganPacks } from '../../../kit/elan-organ/organ-packs.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK = join(REPO, 'plugins', 'research-brief');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

const env = (id: string, facts: Record<string, number>): ArtifactEnvelope => ({ apiVersion: 'elanous/elan-artifact@1', id, kind: 'doc', title: id, path: `/tmp/${id}.md`,
  producedBy: { elan: 'sim', template: 'sim', role: 'sim' }, version: 1, facts });

export async function organFromPlugin(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'organ-pack-'));
  try {
    const root = join(dir, 'state'); mkdirSync(root, { recursive: true });
    const catalog = shippedVerbCatalog().catalog;
    const before = loadOrgans(REPO, catalog, installedOrganPacks(root)).map(o => o.name);
    if (before.includes('research-brief')) return { ok: false, reason: 'the repo already ships research-brief — the pack proves nothing', observed: { before } };
    const installed = await installPlugin(PACK, { root, yes: true, cwd: REPO });
    const packs = installedOrganPacks(root);
    const organ = loadOrgans(REPO, catalog, packs).find(o => o.name === 'research-brief');
    const observed: Record<string, unknown> = { before, installed: installed.name, packs: packs.map(p => p.plugin),
      organ: organ ? { source: organ.source, errors: organ.errors, members: organ.members.map(m => `${m.ref}:${m.resolved}`) } : null };
    if (!organ?.spec) return { ok: false, reason: `the installed pack's organ did not load: ${organ?.errors.join(' · ') ?? 'absent'}`, observed };
    if (organ.source !== 'plugin:research-brief') return { ok: false, reason: `source ${organ.source}`, observed };
    if (organ.members.some(m => !m.resolved)) return { ok: false, reason: 'a member did not resolve from the pack', observed };
    // drive it: the Elans and the owner are the only fakes
    const sp = organ.spec;
    let state: OrganState | null = null; let board = emptyBoard(); let clock = Date.parse('2026-12-04T00:00:00.000Z');
    const brain: ElanBrain = { declared: null, grade: null, route: 'sim-brain', family: 'sim', channel: 'native', model: 'sim:model' } as ElanBrain;
    const ends: Record<string, LiveElanEnd> = {
      research: { verdict: 'done', reason: 'done-when passed', artifacts: [env('research.notes', { headline_value: 3, source_count: 3 })] },
      writer: { verdict: 'done', reason: 'done-when passed', artifacts: [env('report.brief', { headline_value: 3, source_count: 3 })] },
    };
    const asked: string[] = [];
    const deps: LiveOrganDeps = {
      door: { async open(_need, _b, start) { const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; }, release() { /* no lease store */ } },
      async start(req) { return { elan: `elan-${req.template}`, done: new Promise<LiveElanEnd>(r => setTimeout(() => r(ends[req.role]!), 5)) }; },
      brainOf: () => brain,
      async tick(facts, now, tdeps) { const r = await organTick(sp, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
      emit: () => undefined,
      now: () => new Date(clock += 30_000),
      sleep: (ms) => new Promise(r => setTimeout(r, Math.min(ms, 5))),
      aggregate: (i) => runAggregate({ ...i, root: join(dir, 'agg') }),
      human: { ask: (q) => { asked.push(q.node); return { id: 'D-1', options: q.choices }; }, answer: () => ({ choice: 'approve', by: 'sim-owner' }) },
    };
    const units = [{ id: 'notes', role: 'research', goal: 'research notes' }, { id: 'brief', role: 'writer', goal: 'one-page brief' }];
    const r = await driveLiveOrgan({ spec: sp, units, maxTicks: 40, tickEveryMs: 5 }, deps);
    Object.assign(observed, { dissolved: r.dissolved, delivered: r.delivered, package: r.aggregates.at(-1)?.outcome ?? null, asked });
    if (!r.delivered) return { ok: false, reason: `not delivered (package ${r.aggregates.at(-1)?.outcome ?? '-'} · asked ${asked.join(',') || 'none'})`, observed };
    // remove takes it away
    removePlugin(installed.name, root);
    const after = loadOrgans(REPO, catalog, installedOrganPacks(root)).map(o => o.name);
    observed.after = after;
    if (after.includes('research-brief')) return { ok: false, reason: 'removePlugin left the organ loadable', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function organPluginShadow(): Promise<{ ok: boolean; reason?: string; observed: Record<string, unknown> }> {
  const dir = mkdtempSync(join(tmpdir(), 'organ-pack-shadow-'));
  try {
    const root = join(dir, 'state'); mkdirSync(root, { recursive: true });
    // a pack that names event-prep (a repo organ): the research-brief pack with its organ renamed
    const src = join(dir, 'src'); cpSync(PACK, src, { recursive: true });
    const organDir = join(src, 'graphs', 'loop-agents', '_organs');
    cpSync(join(organDir, 'research-brief'), join(organDir, 'event-prep'), { recursive: true });
    rmSync(join(organDir, 'research-brief'), { recursive: true, force: true });
    const yaml = (await import('node:fs')).readFileSync(join(organDir, 'event-prep', 'organ.yaml'), 'utf8').replace('id: research-brief', 'id: event-prep');
    writeFileSync(join(organDir, 'event-prep', 'organ.yaml'), yaml);
    writeFileSync(join(src, 'plugin.yaml'), (await import('node:fs')).readFileSync(join(src, 'plugin.yaml'), 'utf8')
      .replace('id: research-brief', 'id: shadow-pack').replace('_organs/research-brief/organ.yaml', '_organs/event-prep/organ.yaml'));
    writeFileSync(join(src, 'plugin.json'), compilePluginYaml(src));
    await installPlugin(src, { root, yes: true, cwd: REPO });
    const rows = loadOrgans(REPO, shippedVerbCatalog().catalog, installedOrganPacks(root)).filter(o => o.name === 'event-prep');
    const observed = { rows: rows.map(o => ({ source: o.source, loaded: !!o.spec, errors: o.errors })) };
    const repoRow = rows.find(o => o.source === 'repo'); const packRow = rows.find(o => o.source === 'plugin:shadow-pack');
    if (!repoRow?.spec) return { ok: false, reason: 'the repo event-prep did not stay loaded', observed };
    if (!packRow || packRow.spec || !packRow.errors[0]?.startsWith('shadowed:')) return { ok: false, reason: 'the shadowing pack was not reported', observed };
    return { ok: true, observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-FROM-PLUGIN',
  title: 'An organ installed from a plugin pack loads, runs and delivers signed — no src/ edit per organ',
  async run(ctx) {
    const r = await organFromPlugin();
    ctx.recorder.event('organ-pack.end', r.observed);
    return r.ok ? { ok: true } : fail(r.reason!, r.observed);
  },
}, {
  id: 'ELAN-ORGAN-PLUGIN-SHADOW',
  title: 'A pack naming a repo organ is reported as shadowed and never loaded',
  async run(ctx) {
    const r = await organPluginShadow();
    ctx.recorder.event('organ-pack.shadow', r.observed);
    return r.ok ? { ok: true } : fail(r.reason!, r.observed);
  },
}];
