// NEXUS · world guide · live wiring — the port an Elan plugs into (ElanSignalPort) ⊕ the guardian's refresh (WORLD-GUIDE-VIA-NEXUS).
//
// THE PORT (the v5 Elan core's «state-board port» plugs here — LOOP-AGENT-V5 §0a/§0b · 내부 문서 `WORLD-GUIDE` §4):
//   const port = nexusElanSignalPort(stateRoot, 'ELAN-MOVE-1');
//   port.guide()                         → { version, ageMin, model } | null   (S2 load: read once per wake)
//   port.receptors(['need.resource'])    → [{ kind, owner, subscribers, basis, gap? }]
//   port.post({ kind, detail, parent?, ref? })  → { key, outcome: posted|merged|held|refused, receptor }
//   port.mine()                          → this elan's signals (with the receptor's response when answered)
// The elan never reads federation files and never names a receiver. Supervisors read their inbox through `receptorInbox`
// (situation tail line) and answer with `eln signal respond`.
//
// THE REFRESH (guardian duty · graphs/triggers/world-guide-refresh.yaml every 10 min · LLM 0): read the sources through the
// environment's adapter → sign as GUARDIAN → put (new version only when the source hash changed) → renew freshness → repost held
// signals whose kind has an owner again → tick the board's ladder → snapshot <stateRoot>/loop-agents/guardian/world-guide.json
// (guardian KPI world_guide_age_min) → on a new version one bus line «[세계 안내 vN]» (wake only).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signDesiredWrite, WorldWriteRejected } from '../guard.js';
import { buildFederationModel, readFederationSources, type FederationTexts } from './adapters/federation.js';
import { buildSinglePcModel } from './adapters/single-pc.js';
import { minimalWorld, resolveAll, SIGNAL_KINDS, type Receptor, type SignalKind, type WorldModel } from './model.js';
import { GuideStore, guideWritePayload, GUIDE_WRITER, type GuideRead } from './store.js';
import { listSignals, postSignal, repostHeld, SIGNAL_DOMAIN, type ElanSignalInput, type PostResult, type SignalBoardIo, type SignalRow } from './signals.js';

export type GuideAdapter = 'federation' | 'single-pc';

/** The live board io: incident kit (domain elan-signals) · owner wake = one mail from the elan · subscribers = one bus line in their L0 space. */
export function liveSignalBoardIo(stateRoot: string, from: string): SignalBoardIo | null {
  try {
    const live = require('../../../kit/incident/live.js') as typeof import('../../../kit/incident/live.js');
    const mail = live.msgStoreMail(from);
    const board = live.liveIncidentIo(stateRoot, mail, { domain: SIGNAL_DOMAIN });
    const incidents = live.liveIncidentIo(stateRoot, mail);
    if (!board || !incidents) return null;
    return { board, incidents, hear(to, line) {
      const { busPost } = require('../../../op-context-bus/bus.js') as typeof import('../../../op-context-bus/bus.js');
      const { busL0Space } = require('../../../op-context-bus/spaces.js') as typeof import('../../../op-context-bus/spaces.js');
      const { loadOrgMap } = require('../../../org/org-map.js') as typeof import('../../../org/org-map.js');
      busPost(stateRoot, { type: 'status', from: 'ELAN-SIGNALS', body: line.body, refs: line.refs, key: line.key }, { space: busL0Space(to, loadOrgMap().org) });
    } };
  } catch { return null; }
}

export interface ElanSignalPort {
  guide(): GuideRead | null;
  /** The world the elan acts in: the nexus guide · else the minimal world around `parent` (L0 · local only) · else null. */
  world(parent?: string | null): WorldModel | null;
  receptors(kinds?: readonly SignalKind[], o?: { parent?: string | null }): Receptor[];
  post(input: Omit<ElanSignalInput, 'elan'>): PostResult;
  mine(): SignalRow[];
}

/** The port an Elan plugs into. `deps` = test seams (store clock · board io). */
export function nexusElanSignalPort(stateRoot: string, elan: string, deps: { now?: () => Date; io?: SignalBoardIo | null } = {}): ElanSignalPort {
  const now = deps.now ?? (() => new Date());
  const readGuide = (): GuideRead | null => { const s = new GuideStore(stateRoot, now); try { return s.latest(); } finally { s.close(); } };
  const io = (): SignalBoardIo | null => (deps.io !== undefined ? deps.io : liveSignalBoardIo(stateRoot, elan));
  return {
    guide: readGuide,
    world(parent) { const g = readGuide(); return g ? g.model : parent?.trim() ? minimalWorld(parent) : null; },
    receptors(kinds = SIGNAL_KINDS, o = {}) { const g = readGuide(); const m = g ? g.model : o.parent?.trim() ? minimalWorld(o.parent) : null; return m ? resolveAll(m, kinds, o) : []; },
    post(input) {
      const g = readGuide(); const b = io();
      const empty: Receptor = { kind: input.kind, owner: null, subscribers: [], basis: 'none' };
      if (!g && !input.parent?.trim()) return { key: '', outcome: 'refused', receptor: empty, error: 'no world guide in the nexus yet and no parent (L0) to fall back to (eln world guide refresh — guardian)' };
      if (!b) return { key: '', outcome: 'refused', receptor: empty, error: 'signal board unavailable (incident policy unreadable)' };
      return postSignal(b, g ? g.model : minimalWorld(input.parent!), g ? g.version : null, { ...input, elan }, now());
    },
    mine() { const b = io(); return b ? listSignals(b, { elan }) : []; },
  };
}

/** Build the model of an environment (the adapter is the only place that knows the sources). */
export function buildGuideModel(stateRoot: string, adapter: GuideAdapter, o: { singlePcFile?: string; texts?: () => FederationTexts } = {}): { model: WorldModel | null; errors: string[] } {
  if (adapter === 'single-pc') {
    let text: string | null = null;
    try { text = readFileSync(o.singlePcFile ?? join(stateRoot, 'world-guide.single-pc.yaml'), 'utf8'); } catch { text = null; }
    return buildSinglePcModel(text);
  }
  return buildFederationModel(o.texts ? o.texts() : readFederationSources(stateRoot));
}

export interface RefreshResult {
  readonly ok: boolean; readonly version: number | null; readonly changed: boolean; readonly errors: readonly string[];
  readonly gaps: readonly string[]; readonly reposted: readonly string[]; readonly line: string;
}

/** The guardian refresh (one tick). `dryRun` = build ⊕ report, no write. */
export function refreshWorldGuide(stateRoot: string, o: { adapter?: GuideAdapter; now?: () => Date; dryRun?: boolean; io?: SignalBoardIo | null; singlePcFile?: string; texts?: () => FederationTexts } = {}): RefreshResult {
  const now = o.now ?? (() => new Date());
  const adapter = o.adapter ?? 'federation';
  const { model, errors } = buildGuideModel(stateRoot, adapter, { singlePcFile: o.singlePcFile, texts: o.texts });
  if (!model && !o.dryRun) {
    let lastAge: number | null = null;
    try { const s = new GuideStore(stateRoot, now); try { lastAge = s.latest()?.ageMin ?? null; } finally { s.close(); } } catch { lastAge = null; }
    writeGuideSnapshot(stateRoot, { version: null, changed: false, ageMin: lastAge ?? 1_000_000, gaps: [], adapter, error: errors.slice(0, 3).join(' · '), at: now().toISOString() });
  }
  if (!model) return { ok: false, version: null, changed: false, errors, gaps: [], reposted: [], line: `world guide: build failed (${adapter}) — ${errors.slice(0, 3).join(' · ')}` };
  const gaps = resolveAll(model).filter(r => r.gap).map(r => r.gap!.key);
  if (o.dryRun) return { ok: true, version: null, changed: false, errors, gaps, reposted: [], line: `world guide (dry-run · ${adapter}) hash ${model.sourceHash.slice(0, 12)} · gaps ${gaps.length}` };
  const store = new GuideStore(stateRoot, now);
  let version: number; let changed: boolean;
  try {
    const signature = signDesiredWrite(stateRoot, GUIDE_WRITER, guideWritePayload(model));
    ({ version, changed } = store.put(model, { by: GUIDE_WRITER, signature }));
    store.touch();
  } catch (e) {
    // The KPI must see the age grow while refresh fails: snapshot the last good version's age (null = never written).
    let lastAge: number | null = null;
    try { lastAge = store.latest()?.ageMin ?? null; } catch { lastAge = null; }
    store.close();
    writeGuideSnapshot(stateRoot, { version: null, changed: false, ageMin: lastAge, gaps, adapter, error: e instanceof Error ? e.message : String(e), at: now().toISOString() });
    const recovery = e instanceof WorldWriteRejected && e.code === 'no-key' && e.subject === GUIDE_WRITER
      ? ' · requires 👑 approval before issuing the key once in this universe' : '';
    return { ok: false, version: null, changed: false, errors: [e instanceof Error ? e.message : String(e)], gaps, reposted: [], line: `world guide: write refused — ${e instanceof Error ? e.message : String(e)}${recovery}` };
  }
  store.close();
  const io = o.io !== undefined ? o.io : liveSignalBoardIo(stateRoot, GUIDE_WRITER);
  let reposted: string[] = [];
  if (io) {
    try { reposted = repostHeld(io, model, version, now(), GUIDE_WRITER).reposted; } catch { /* fail-soft: next tick */ }
    try { (require('../../../kit/incident/index.js') as typeof import('../../../kit/incident/index.js')).tick(io.board, now()); } catch { /* fail-soft */ }
  }
  writeGuideSnapshot(stateRoot, { version, changed, ageMin: 0, gaps, adapter, sourceHash: model.sourceHash, at: now().toISOString() });
  if (changed && o.io === undefined) try {
    const { busPost } = require('../../../op-context-bus/bus.js') as typeof import('../../../op-context-bus/bus.js');
    busPost(stateRoot, { type: 'status', from: GUIDE_WRITER, key: `world-guide:v${version}`, refs: [`world-guide:v${version}`],
      body: `[세계 안내 v${version}] 원천이 바뀌어 세계 모델을 갱신했다(${adapter} · ${model.sourceHash.slice(0, 12)}) · 주인 없는 신호 ${gaps.length} · 엘란은 다음 깨움부터 새 주인으로 보낸다` });
  } catch { /* wake line is best-effort — the version is the fact */ }
  return { ok: true, version, changed, errors, gaps, reposted,
    line: `world guide v${version}${changed ? ' (new)' : ' (unchanged)'} · ${adapter} · gaps ${gaps.length}${gaps.length ? ` [${gaps.join(', ')}]` : ''} · reposted ${reposted.length}` };
}

/** <stateRoot>/loop-agents/guardian/world-guide.json — guardian KPI world_guide_age_min reads `ageMin` (rewritten by every refresh). */
export function writeGuideSnapshot(stateRoot: string, snap: Record<string, unknown>): void {
  try {
    const dir = join(stateRoot, 'loop-agents', 'guardian');
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.world-guide.json.${process.pid}`);
    writeFileSync(tmp, JSON.stringify({ schema: 'world-guide-snapshot/1', ...snap }, null, 2));
    renameSync(tmp, join(dir, 'world-guide.json'));
  } catch { /* fail-soft — KPI reads «unknown» */ }
}

/** The kinds an agent declares in its agent.yaml `receptors:` (by address · identity.address) — [] when none. */
export function declaredReceptors(address: string, repoRoot: string = join(import.meta.dir, '../../../..')): SignalKind[] {
  try {
    const { readdirSync } = require('node:fs') as typeof import('node:fs');
    const { parse } = require('yaml') as typeof import('yaml');
    const dir = join(repoRoot, 'graphs', 'loop-agents');
    for (const id of readdirSync(dir)) {
      let y: { identity?: { address?: string }; receptors?: unknown };
      try { y = parse(readFileSync(join(dir, id, 'agent.yaml'), 'utf8')) ?? {}; } catch { continue; }
      if (String(y.identity?.address ?? '').toUpperCase() !== address.toUpperCase()) continue;
      return Array.isArray(y.receptors) ? y.receptors.map(String).filter((k): k is SignalKind => (SIGNAL_KINDS as readonly string[]).includes(k)) : [];
    }
  } catch { /* fail-open */ }
  return [];
}

/** One situation-tail line for a supervisor tick: its open Elan signals (declared receptor kinds) ⊕ what it hears ·
 *  owned-but-undeclared kinds are flagged (the org moved a signal to it — declare the receptor or fix the R&R). '' = nothing. */
export function receptorTailLine(address: string, o: { stateRoot?: string; io?: SignalBoardIo | null; declared?: readonly SignalKind[] } = {}): string {
  try {
    const stateRoot = o.stateRoot ?? (require('../../../autopilot/state-paths.js') as typeof import('../../../autopilot/state-paths.js')).elanousStateRoot();
    const io = o.io !== undefined ? o.io : liveSignalBoardIo(stateRoot, address);
    if (!io) return '';
    const { receptorInbox } = require('./signals.js') as typeof import('./signals.js');
    const declared = o.declared ?? declaredReceptors(address);
    const box = receptorInbox(io, address);
    const mine = box.owns.filter(r => declared.includes(r.kind));
    const stray = box.owns.filter(r => !declared.includes(r.kind));
    if (!box.owns.length && !box.hears.length) return '';
    const head = mine.slice(0, 4).map(r => `${r.kind} ${r.key}`).join(' · ');
    return `엘란 신호: 내 몫 ${mine.length}${head ? ` (${head}${mine.length > 4 ? ' …' : ''})` : ''} · 구독 ${box.hears.length}`
      + `${stray.length ? ` · 선언 밖 ${stray.length}(${[...new Set(stray.map(r => r.kind))].join(',')} — agent.yaml receptors 확인)` : ''} · 답 = eln signal respond <key> <verb> --by ${address}`;
  } catch { return ''; }
}
