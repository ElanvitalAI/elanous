// Elan world guide — what an Elan knows about the environment it wakes in (대표 12-02 22:2x «넥서스를 통해서 수호자가 현재 세계에 대한
// 안내를 해야 움직여야 · 현재 엘라누스 환경에 최적화된 형태로는 개발하지 않음»).
//
// S: an Elan runs on HQ with a federation (hosts · guardian · trains · gates), on one laptop, or on a customer PC.
// C: code that names our paths, hosts, seats or trains only works here — and a missing federation would stop it cold.
// Q: where does an Elan learn which organs it may grow, which secrets exist, where its memory lives, who owns each signal, and
//    where the domain's places (repo · train · gate) are?
// A: one question at wake — the world guide (a port: the nexus answer, owned by the resource steward · WORLD-GUIDE-VIA-NEXUS). The
//    answer is a world model; the Elan life reads only it. No guide (or a guide that does not answer) → the MINIMAL world: one local
//    organ, no secrets, local memory, signals to the log only. Never a refusal for lack of a federation.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { BatchHost } from '../../worker/fleet-batch.js';
import type { ElanSignalKind } from './task-spec.js';

/** Who owns a signal kind in this world (the receptor wiring is another unit's function — this is its port). */
export interface ElanReceptor { readonly owner: string | null; readonly subscribers: readonly string[] }
export type ElanReceptorResolver = (kind: ElanSignalKind) => ElanReceptor | null;

export interface ElanWorld {
  /** The world's own name (what the guide calls it) — `minimal` when no guide answered. */
  readonly name: string;
  readonly minimal: boolean;
  /** Universe state root for shared operational observations, when supplied by the world. */
  readonly stateRoot?: string;
  /** Host facts for the organ concurrency budget; absent means the local host. */
  readonly host?: BatchHost;
  /** Organs (fleet driver ids) this world lets an Elan grow, in no particular order (the template's ladder keeps the order). */
  readonly organs: readonly string[];
  /** Skills · plugin bundles this world can run as capability providers (an Elan pack's workflow names the ones it calls). */
  readonly skillsAvailable: readonly string[];
  /** Lease names the world can supply (an Elan leases scope ∩ this). */
  readonly secrets: readonly string[];
  /** The world requires explicit approval before a workflow can start work that may push. */
  readonly pushApprovalRequired?: boolean;
  /** Ceilings the world puts over a template's budget (null = none). */
  readonly budget: { readonly wallMin: number | null; readonly ticks: number | null; readonly organs: number | null };
  /** Where Elan memory lives (the 3-layer memory store root) and who the tenant is. */
  readonly memory: { readonly root: string; readonly tenant: string; readonly universe: 'prod' | 'test' | 'sim' | 'replay' };
  /** Where the Elan pack growth layer lives. */
  readonly packRoot: string;
  /** Where the Elan ledger lives. */
  readonly ledgerRoot: string;
  /** Named places of the domain (repo · train · gate …) — the Elan pack names the ones it needs. */
  readonly locations: Readonly<Record<string, string>>;
  /** Area-key values the world knows (repo · host …) — a request may add its own. */
  readonly area: Readonly<Record<string, string>>;
  /** Env names an organ keeps after sanitize (everything else is dropped). */
  readonly envKeep: readonly string[];
  /** The state board file signals are written to · null = log only. */
  readonly signalBoard: string | null;
  readonly receptors: ElanReceptorResolver | null;
  /** ELAN-WORKDIR-CONTRACT (대표 12-03 21:3x «세포 수용체처럼 세계가 엘란에게 정보를 준다 · 힌트를 많이 주면 적응형이 떨어진다»):
   *  the facts a body's workdir contract is resolved from — each with WHERE it came from. A fact the world does not give is
   *  null: the Elan names it (typed «unobservable» signal · envelope `workdir.missing`), it never guesses it. */
  readonly workdir?: ElanWorldWorkdir;
}

/** One world fact and its source (`world-guide v3 (federation)` · `minimal: working directory` …). */
export interface ElanWorldFact<T> { readonly value: T; readonly source: string }
export type ElanUniverseName = 'prod' | 'test' | 'sim' | 'replay';
/** Where a body's gate (pregate) runs in this world — the tool name and the hosts it may run on (null = local). */
export interface ElanWorldGate { readonly tool: string; readonly hosts: readonly string[]; readonly hostRole?: string | null; readonly mode: string | null }
export interface ElanWorldWorkdir {
  readonly universe: ElanWorldFact<ElanUniverseName> | null;
  /** The source repo bodies branch from (absolute). */
  readonly repo: ElanWorldFact<string> | null;
  /** Body worktrees / salvage under the repo (relative). */
  readonly worktreeRoot: ElanWorldFact<string> | null;
  readonly salvageRoot: ElanWorldFact<string> | null;
  /** The eln argv the world names · null = the parent's own entry (self-observed — never a PATH lookup). */
  readonly eln: ElanWorldFact<readonly string[]> | null;
  readonly gate: ElanWorldFact<ElanWorldGate> | null;
}

/** The workdir part of a nexus world model (world-model/1 `workdir` · adapter-filled · src/nexus/world/guide/model.ts GuideWorkdir). */
export interface GuideWorkdirFacts {
  readonly repo?: string | null;
  readonly worktreeRoot?: string | null;
  readonly salvageRoot?: string | null;
  readonly eln?: readonly string[] | null;
  readonly gate?: ElanWorldGate | null;
}

/** Lay the world guide's workdir facts over a world (the guide wins · each fact keeps «world-guide vN (adapter)» as its source).
 *  A fact the guide leaves unset keeps the world's own (minimal default) — the guide never erases a fact it does not know. Pure. */
export function overlayGuideWorkdir(world: ElanWorld, guide: { readonly version: number; readonly adapter: string; readonly workdir?: GuideWorkdirFacts | null }): ElanWorld {
  const g = guide.workdir;
  if (!g) return world;
  const src = `world-guide v${guide.version} (${guide.adapter})`;
  const base: ElanWorldWorkdir = world.workdir ?? { universe: null, repo: null, worktreeRoot: null, salvageRoot: null, eln: null, gate: null };
  const pick = <T>(v: T | null | undefined, own: ElanWorldFact<T> | null): ElanWorldFact<T> | null => (v === undefined || v === null ? own : { value: v, source: src });
  const workdir: ElanWorldWorkdir = {
    universe: base.universe,
    repo: pick(g.repo, base.repo), worktreeRoot: pick(g.worktreeRoot, base.worktreeRoot), salvageRoot: pick(g.salvageRoot, base.salvageRoot),
    eln: pick(g.eln, base.eln), gate: pick(g.gate, base.gate),
  };
  return { ...world, workdir, locations: workdir.repo ? { ...world.locations, repo: workdir.repo.value } : world.locations };
}

/** A plain (non-git) folder names no repo: neither the workdir nor the locations carry one,
 *  even when a world guide would overlay one — the body works in its own contract dir. */
export function plainFolderWorld<W extends { readonly workdir?: ElanWorldWorkdir | null; readonly locations: Readonly<Record<string, string>> }>(world: W): W {
  const { repo: _repo, ...locations } = world.locations;
  return { ...world, locations, ...(world.workdir ? { workdir: { ...world.workdir, repo: null } } : {}) };
}

export interface WorldGuideRequest {
  readonly template: string;
  readonly goal: string;
  readonly ladder: readonly string[];
  readonly secretScope: readonly string[];
  readonly signals: readonly ElanSignalKind[];
  readonly needs: readonly string[];
}
/** The guide port — production: the nexus world guide (WORLD-GUIDE-VIA-NEXUS) · test universe: a fixture world. */
export type WorldGuidePort = (request: WorldGuideRequest) => Promise<ElanWorld | null>;

export interface MinimalWorldInput {
  /** The Elan's own state root (ledger · memory · pack growth live under it). */
  readonly stateRoot: string;
  /** The one organ this host can grow without a federation. */
  readonly localOrgan: string;
  /** The working directory (the `repo` place and area). */
  readonly cwd: string;
  readonly universe: 'prod' | 'test' | 'sim' | 'replay';
  /** Env names kept after sanitize (the minimal process environment of this OS). */
  readonly envKeep: readonly string[];
  /** Body worktree / salvage roots under the repo (the local organ's own layout · worker-fleet.yaml) — absent = unobservable. */
  readonly bodyRoots?: { readonly worktreeRoot: string; readonly salvageRoot: string; readonly source: string };
}

const digest = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);

/** The minimal world: one local organ · no secrets · no skills · local memory · signals to the log. */
export function minimalWorld(input: MinimalWorldInput): ElanWorld {
  const root = join(input.stateRoot, 'elans');
  return {
    name: 'minimal',
    minimal: true,
    stateRoot: input.stateRoot,
    organs: [input.localOrgan],
    skillsAvailable: [],
    secrets: [],
    budget: { wallMin: null, ticks: null, organs: null },
    memory: { root: join(root, 'memory'), tenant: 'local', universe: input.universe },
    packRoot: join(root, 'packs'),
    ledgerRoot: join(root, 'ledger'),
    locations: { repo: input.cwd },
    area: { repo: `r${digest(input.cwd)}`, host: 'local' },
    envKeep: input.envKeep,
    signalBoard: null,
    receptors: null,
    // the single-PC defaults: this process's universe · the working directory · the local organ's layout · the parent's own eln ·
    // no gate (local) — each fact says it is the minimal default, so the envelope shows what the world did NOT tell
    workdir: {
      universe: { value: input.universe, source: 'minimal: this process' },
      repo: { value: input.cwd, source: 'minimal: working directory' },
      worktreeRoot: input.bodyRoots ? { value: input.bodyRoots.worktreeRoot, source: `minimal: ${input.bodyRoots.source}` } : null,
      salvageRoot: input.bodyRoots ? { value: input.bodyRoots.salvageRoot, source: `minimal: ${input.bodyRoots.source}` } : null,
      eln: null,
      gate: null,
    },
  };
}

/** Ask the guide; no guide, a null answer or a throw → the minimal world (the reason is kept for the receipt). */
export async function askWorld(guide: WorldGuidePort | null, request: WorldGuideRequest, fallback: () => ElanWorld): Promise<{ world: ElanWorld; reason: string }> {
  if (!guide) return { world: fallback(), reason: 'no world guide bound — minimal world' };
  try {
    const w = await guide(request);
    if (w) return { world: w, reason: `world guide answered (${w.name})` };
    return { world: fallback(), reason: 'world guide had no answer — minimal world' };
  } catch (error) {
    return { world: fallback(), reason: `world guide failed (${error instanceof Error ? error.message : String(error)}) — minimal world` };
  }
}

/** The organ env after sanitize: only the kept names of the parent env (secrets arrive later as lease handles, never values). */
export function sanitizedEnv(parent: Readonly<Record<string, string | undefined>>, keep: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keep) { const v = parent[k]; if (typeof v === 'string') out[k] = v; }
  return out;
}

/** The area id (memory and warm-reuse scope) from the template's area-key parts · a missing part → null (refused). */
export function areaOf(parts: readonly string[], world: ElanWorld, request: Readonly<Record<string, string>>): { id: string; values: Record<string, string> } | { missing: string[] } {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const p of parts) {
    const v = request[p] ?? world.area[p];
    if (typeof v === 'string' && v.trim()) values[p] = v.trim(); else missing.push(p);
  }
  if (missing.length) return { missing };
  return { id: `a${digest(parts.map(p => `${p}=${values[p]}`).join('\n'))}`, values };
}
