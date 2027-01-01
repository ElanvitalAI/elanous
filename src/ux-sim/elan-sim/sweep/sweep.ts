// ELAN-SIM-FED-SWEEP (대표 12-12 16:0x «엘란 시뮬 통해서 적극 연방 전체 문제를 잘 캐치 · 엘란 시뮬도 더 고도화» · 16:1x «위브 · TUI(els)»)
// — 정본 내부 문서 `ELAN-SIM` §12.
// S: the elan sim ran only at the PR gate (#45572); the 12-12 federation audit found TC 꼴 4 · 멈춤 5 · 저하 11 by hand.
// C: no clock re-ran the shipped scenes on the installed code, compared each Elan's real ticks with the expected shape, or read
//    the screens a person reads.
// Q: how does the elan sim become an organ that patrols the whole federation every hour and finds the shape first?
// A: four layers, each a pure detector over one reading — ① scenes (every registered elan-sim-scene@1 on the installed policy +
//    code · the gate's engine) ② live (each Elan's own ledger vs the audit's yardsticks) ③ tui (els panes, read only) ④ replay
//    (recent real judgements on the replay brain — skipped honestly until ELAN-SIM-BRAIN-REPLAY lands) → `record`: one ledger
//    row per (elan · shape), repeats fold, a new shape seen twice becomes one board cell (owner = the Elan's liaison up),
//    one folded mail to COS. The Weave graphs/triggers/elan-sim-fed-sweep.yaml calls each layer as one node (src/…/node.ts);
//    `eln sim elan-sweep` runs the same layers in one process.
//
// 세 얼굴: 관측 = findings.jsonl (one row per sweep per key) ⊕ state.json ⊕ the per-layer run files / 판단 근거 =
//          graphs/policies/elan-sim-sweep.yaml / 수복과 인계 = a board cell per new shape (owner liaison up) ⊕ the one COS
//          mail · no card, no page, no key into any pane.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { acquireLockSync } from '../../../storage/file-lock.js';
import { join } from 'node:path';
import { loadLiaisonMap, type LiaisonMap } from '../../../kit/liaison/index.js';
import { loadElanSimPolicy, REPO_ROOT } from '../policy.js';
import { runElanSimScene } from '../run.js';
import { parseElanSimScene, ELAN_SIM_SCENE_SCHEMA } from '../scene.js';
import {
  appendRows, ledgerPaths, mailBody, planCells, readRows, readSweepState, toRows, writeSweepState,
  type CellBoard, type Finding, type FindingRow, type FindingSource, type SweepState,
} from './findings.js';
import { bodyCheck, detectLive, readLive, type ElanLedgerReading } from './live.js';
import { severityOf, type SweepPolicy } from './policy.js';
import { detectTui, readTui, type ElsPort, type TuiReading } from './tui.js';

export interface LayerResult {
  readonly layer: FindingSource;
  /** ok · skipped (with why) — a skipped layer is never «all clear» */
  /** ok · partial (some of what it should read was not read — named in why) · skipped — only ok counts as «observed all» */
  readonly status: 'ok' | 'partial' | 'skipped';
  readonly why: string | null;
  readonly findings: Finding[];
  /** counts the layer saw (scenes run · elans read · panes read) */
  readonly seen: Record<string, number>;
  /** state the layer hands to `record` (sizes · screens) */
  readonly carry?: Partial<Pick<SweepState, 'sizes' | 'screens'>>;
  /** live: Elans with ticks and 0 actions over the whole window (the TUI mismatch reading) */
  readonly actionless?: string[];
}

// ── ① scenes ────────────────────────────────────────────────────────────────────────────────────────────────────
/** Every registered scene (all agent dirs under the scenes root) on `repoRoot`'s policy + code. Pass / unsupported are counted;
 *  fail / error are findings (a `known_defect:` scene that fails is counted as known, not a finding). */
export async function sweepScenes(p: SweepPolicy, repoRoot = REPO_ROOT): Promise<LayerResult> {
  const sim = loadElanSimPolicy(join(repoRoot, 'graphs/policies/elan-sim.yaml'));
  const root = join(repoRoot, sim.scenesRoot);
  // a missing scenes root on an install is a broken install, never «0 scenes, all clear»
  if (!existsSync(root)) return { layer: 'scene', status: 'skipped', why: `scenes root missing: ${sim.scenesRoot}`, findings: [], seen: { files: 0 } };
  const unreadable: string[] = [];
  const files = readdirSync(root).sort().flatMap(dir => {
    const d = join(root, dir);
    try { return statSync(d).isDirectory() ? readdirSync(d).filter(n => /\.ya?ml$/u.test(n)).sort().map(n => join(d, n)) : []; } catch { unreadable.push(dir); return []; }
  });
  if (files.length > p.scenes.maxFiles) return { layer: 'scene', status: 'skipped', why: `scenes ${files.length} > max_files ${p.scenes.maxFiles}`, findings: [], seen: { files: files.length } };
  const seen = { files: files.length, pass: 0, fail: 0, unsupported: 0, error: 0, known: 0, other: 0 };
  const findings: Finding[] = [];
  const blind = new Set<string>();
  for (const file of files) {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch (e) {
      const name = file.split('/').slice(-2).join('/');
      seen.error += 1;
      findings.push({ elan: name.split('/')[0]!.toUpperCase(), shape: 'scene-error', subject: name, evidence: `${name} 읽기 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`, severity: severityOf(p, 'scene-error'), source: 'scene' });
      continue;
    }
    // a world scene of another engine (not elan-sim-scene@1) is not this layer's
    if (!text.includes('elan-sim-scene/v1') && !text.includes(ELAN_SIM_SCENE_SCHEMA)) { seen.other += 1; continue; }
    const name = file.split('/').slice(-2).join('/');
    const parsed = parseElanSimScene(text, file.split('/').pop() ?? file);
    if (!parsed.scene) {
      seen.error += 1;
      findings.push({ elan: name.split('/')[0]!.toUpperCase(), shape: 'scene-error', subject: name, evidence: `${name} 장면 거절: ${parsed.errors.slice(0, 2).join(' · ')}`.slice(0, 400), severity: severityOf(p, 'scene-error'), source: 'scene' });
      continue;
    }
    const r = await runElanSimScene(parsed.scene, { policy: sim, repoRoot });
    const elan = r.agent.toUpperCase();
    if (r.verdict === 'pass') { seen.pass += 1; continue; }
    if (r.verdict === 'unsupported') {
      seen.unsupported += 1;
      if (!blind.has(elan)) {
        blind.add(elan);
        findings.push({ elan, shape: 'scene-sim-blind', subject: elan, evidence: `${r.scene}: ${r.reason ?? 'Scene simulation is unsupported'}`.slice(0, 400), severity: severityOf(p, 'scene-sim-blind'), source: 'scene' });
      }
      continue;
    }
    // a pinned, not-yet-fixed defect (ELAN-SIM-SCENE-* `known_defect:` · verdict known-defect once #45630 lands) is counted, not found
    if ((r.verdict as string) === 'known-defect' || (r.verdict === 'fail' && /^known_defect:/mu.test(text))) { seen.known += 1; continue; }
    if (r.verdict === 'fail') {
      seen.fail += 1;
      const bad = r.expect.filter(e => !e.pass).map(e => e.why.slice(0, 120));
      findings.push({ elan, shape: 'scene-fail', subject: r.scene, evidence: `${r.scene}: 기대 ${r.totals.expectFail}건 어긋남 — ${bad.slice(0, 2).join(' · ')}`.slice(0, 400), severity: severityOf(p, 'scene-fail'), source: 'scene' });
    } else {
      seen.error += 1;
      findings.push({ elan, shape: 'scene-error', subject: r.scene, evidence: `${r.scene}: ${r.reason ?? 'error'}`.slice(0, 400), severity: severityOf(p, 'scene-error'), source: 'scene' });
    }
  }
  return { layer: 'scene', status: unreadable.length ? 'partial' : 'ok', why: unreadable.length ? `unreadable scene dirs: ${unreadable.join(',')}` : null, findings, seen };
}

// ── ② live ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function sweepLive(p: SweepPolicy, o: { stateRoot: string; repoRoot?: string; map: LiaisonMap | null; prev: SweepState; now: Date; readings?: ElanLedgerReading[] }): LayerResult {
  const readings = o.readings ?? readLive(o.stateRoot, o.repoRoot ?? REPO_ROOT, p, o.now);
  if (!readings.length) return { layer: 'live', status: 'skipped', why: `no Elan home under ${o.stateRoot}`, findings: [], seen: { elans: 0 } };
  const findings = detectLive(readings, { hasBody: bodyCheck(o.map), prevSizes: o.prev.sizes, now: o.now }, p);
  const sizes: SweepState['sizes'] = {};
  for (const r of readings) for (const f of r.files) sizes[f.path] = { bytes: f.bytes, at: o.now.toISOString() };
  // «?» = a ledger that exists and could not be read whole (not an Elan that keeps no cases.jsonl)
  const unknown = readings.filter(
    r => r.unreadable || (r.kind === 'loop' && !r.noLedger && (r.ticks === null || r.actions === null || r.breachTicks === null || r.breachZeroTicks === null)),
  ).map(r => r.id);
  const unknownLevels = readings.filter(r => r.level === null).map(r => r.id);
  const unknownWriters = readings.filter(r => (r.unknownWriterTicks ?? 0) > 0).map(r => `${r.id}: ${r.unknownWriterTicks}`);
  const actionless = readings.filter(r => !r.retired && r.ticks !== null && r.ticks > 0 && r.actions === 0).map(r => r.address);
  const gaps = [...(unknown.length ? [`«?» (ledger unreadable or tail short of the window): ${unknown.join(',')}`] : []), ...(unknownLevels.length ? [`«?» (agent level unreadable): ${unknownLevels.join(',')}`] : []), ...(unknownWriters.length ? [`unknown tick writer: ${unknownWriters.join(',')}`] : [])];
  return {
    layer: 'live', status: gaps.length ? 'partial' : 'ok', why: gaps.length ? gaps.join(' · ') : null, findings,
    seen: { elans: readings.length, loops: readings.filter(r => r.kind === 'loop').length, organs: readings.filter(r => r.kind === 'organ').length, unknown: unknown.length + unknownLevels.length + unknownWriters.length },
    carry: { sizes }, actionless,
  };
}

// ── ③ tui ───────────────────────────────────────────────────────────────────────────────────────────────────────
export function sweepTui(p: SweepPolicy, o: { port?: ElsPort; reading?: TuiReading | null; prev: SweepState; actionless: ReadonlySet<string>; now: Date }): LayerResult {
  const reading = o.reading !== undefined ? o.reading : o.port ? readTui(o.port, p, o.now) : null;
  if (!reading) return { layer: 'tui', status: 'skipped', why: 'els did not answer (ls --json --local)', findings: [], seen: { panes: 0 } };
  const r = detectTui(reading.snaps, o.prev.screens, o.actionless, p, o.now);
  const gaps = [...(reading.failed.length ? [`read failed: ${reading.failed.join(',')}`] : []), ...(reading.omitted ? [`over max_panes: ${reading.omitted}`] : [])];
  // a pane not read keeps its last screen memo (its «same screen» clock is not reset by a failed read)
  const screens = { ...Object.fromEntries(reading.failed.filter(x => o.prev.screens[x]).map(x => [x, o.prev.screens[x]!])), ...r.screens };
  return { layer: 'tui', status: gaps.length ? 'partial' : 'ok', why: gaps.length ? gaps.join(' · ') : null, findings: r.findings,
    seen: { panes: reading.snaps.length, failed: reading.failed.length, omitted: reading.omitted }, carry: { screens } };
}

// ── ④ replay ────────────────────────────────────────────────────────────────────────────────────────────────────
/** Re-run recent real judgements on the replay brain. The brain tape (ELAN-SIM-BRAIN-REPLAY · #45628) is not on this install
 *  until it lands — the layer says so (skipped), it never passes as «no flip». */
export function sweepReplay(repoRoot = REPO_ROOT): LayerResult {
  const tape = join(repoRoot, 'src/ux-sim/elan-sim/brain-tape.ts');
  if (!existsSync(tape)) return { layer: 'replay', status: 'skipped', why: 'replay brain (ELAN-SIM-BRAIN-REPLAY) not on this install', findings: [], seen: { turns: 0 } };
  return { layer: 'replay', status: 'skipped', why: 'replay brain present — the flip detector lands in the follow-up (ELAN-SIM-FED-SWEEP · replay)', findings: [], seen: { turns: 0 } };
}

/** Elans the live layer saw doing nothing (the TUI mismatch reading). */
export const actionlessOf = (live: LayerResult): Set<string> => new Set(live.actionless ?? []);

// ── record ──────────────────────────────────────────────────────────────────────────────────────────────────────
export interface RecordPorts {
  readonly board: CellBoard | null;
  readonly mail: ((to: string, from: string, kind: string, body: string) => boolean) | null;
}
export interface RecordResult {
  readonly rows: FindingRow[];
  readonly cells: { id: string; owner: string; key: string }[];
  readonly cellErrors: string[];
  readonly mailed: boolean;
  readonly mail: string | null;
}
/** Write the sweep: rows → ledger · cells → board · one mail → COS · state (sizes · screens · cells today). `dryRun` writes nothing. */
export function recordSweep(layers: readonly LayerResult[], p: SweepPolicy, o: { stateRoot: string; map: LiaisonMap | null; now: Date; ports: RecordPorts; dryRun?: boolean }): RecordResult {
  if (o.dryRun) return recordUnlocked(layers, p, o);
  // one writer at a time: two overlapping sweeps must not both spend the same day's cell room or fold the same history twice
  const paths = ledgerPaths(o.stateRoot, p);
  mkdirSync(paths.dir, { recursive: true });
  const lock = join(paths.dir, 'record.lock');
  // the repo's one lock primitive (storage/file-lock: atomic exclusive create · holder pid · release only our own inode):
  // a live holder is never displaced (record is seconds — staleMs is a day), a dead holder's lock is broken.
  let release: () => void;
  try { release = acquireLockSync(lock, { breakDeadHolder: true, staleMs: 86_400_000, retryBusyMs: 200, maxTries: 10 }); }
  catch { throw new Error(`elan-sim sweep record: another record holds ${lock}`); }
  try { return recordUnlocked(layers, p, o); } finally { release(); }
}
function recordUnlocked(layers: readonly LayerResult[], p: SweepPolicy, o: { stateRoot: string; map: LiaisonMap | null; now: Date; ports: RecordPorts; dryRun?: boolean }): RecordResult {
  const paths = ledgerPaths(o.stateRoot, p);
  const at = o.now.toISOString();
  const history = readRows(paths.findings);
  const prev = readSweepState(paths.state);
  const rows = toRows(layers.flatMap(l => l.findings), history, at, prev.directiveSweepAt ?? null);
  // any directive layer this sweep (skipped included) moves the clock — a broken ledger breaks the streak, it never bridges it
  const directiveRan = layers.some(l => l.layer === 'directive');
  const day = at.slice(0, 10);
  const cellsToday = prev.cellsDay === day ? prev.cellsToday : 0;
  const ownerOf = (elan: string): string | null => o.map?.actors.get(elan.toUpperCase())?.up ?? null;
  const plans = o.ports.board ? planCells(rows, p, ownerOf, cellsToday, o.ports.board) : [];
  const cells: RecordResult['cells'] = [];
  const cellErrors: string[] = [];
  for (const c of plans) {
    if (o.dryRun) { cells.push({ id: c.id, owner: c.owner, key: c.key }); continue; }
    try { o.ports.board!.add(c.input); cells.push({ id: c.id, owner: c.owner, key: c.key }); } catch (e) { cellErrors.push(`${c.id}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`); }
  }
  const cellOf = new Map(cells.map(c => [c.key, c.id]));
  const written = rows.map(r => (cellOf.has(r.key) ? { ...r, cell: cellOf.get(r.key)! } : r));
  const status = Object.fromEntries(layers.map(l => [l.layer, l.status === 'ok' ? `${l.findings.length}` : l.status === 'partial' ? `${l.findings.length}·부분(${l.why})` : `건너뜀(${l.why})`])) as Record<FindingSource, string>;
  const body = mailBody({ at, rows: written, cells, layers: status }, p, paths.findings);
  // a mail the door refused last sweep goes out with this one (only_when_new would otherwise drop it for good)
  const send = prev.mailPending ? [prev.mailPending, body].filter(Boolean).join('\n---\n') : body;
  let mailed = false;
  if (!o.dryRun) {
    appendRows(paths.findings, written);
    if (send && o.ports.mail) mailed = o.ports.mail(p.mail.to, p.mail.from, p.mail.kind, send);
    const carry = Object.assign({}, ...layers.map(l => l.carry ?? {})) as Partial<SweepState>;
    writeSweepState(paths.state, {
      lastSweepAt: at, sizes: carry.sizes ?? prev.sizes, screens: carry.screens ?? prev.screens,
      cellsDay: day, cellsToday: cellsToday + cells.length,
      // kept until a door takes it (a refused post, or no door this run) — never dropped
      mailPending: send && !mailed ? send.slice(-8000) : null,
      directiveSweepAt: directiveRan ? at : prev.directiveSweepAt ?? null,
    });
  }
  return { rows: written, cells, cellErrors, mailed, mail: send };
}

// ── per-layer run files (the Weave nodes hand results to `record` through these) ─────────────────────────────────
// Isolated per run: <run>/<runId>/<layer>.json — a single-node Play or an overlapping sweep never reads another run's layers.
const RUN_ID = /^[A-Za-z0-9._-]{1,80}$/u;
export const runIdFromEnv = (env: NodeJS.ProcessEnv = process.env): string => {
  const id = (env.ELANOUS_GRAPH_RUN_ID ?? env.ELANOUS_RUN_ID ?? '').trim();
  return RUN_ID.test(id) ? id : 'manual';
};
export function writeLayer(stateRoot: string, p: SweepPolicy, r: LayerResult, now: Date, runId: string): string {
  const dir = join(ledgerPaths(stateRoot, p).run, runId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${r.layer}.json`);
  writeFileSync(file, JSON.stringify({ at: now.toISOString(), ...r }));
  return file;
}
/** This run's layer results (written within `maxAgeMin` — a stale `manual` dir is not this run's). */
export function readLayers(stateRoot: string, p: SweepPolicy, now: Date, maxAgeMin: number, runId: string): LayerResult[] {
  const dir = join(ledgerPaths(stateRoot, p).run, runId);
  const out: LayerResult[] = [];
  for (const layer of ['scene', 'live', 'tui', 'replay', 'directive'] as const) {
    try {
      const j = JSON.parse(readFileSync(join(dir, `${layer}.json`), 'utf8')) as LayerResult & { at: string };
      if (now.getTime() - Date.parse(j.at) <= maxAgeMin * 60_000) out.push(j);
    } catch { /* not run in this run */ }
  }
  return out;
}
/** Drop run dirs older than `keepH` (the ledger row is the record; the run files are only the hand-off between nodes). */
export function pruneRuns(stateRoot: string, p: SweepPolicy, now: Date, keepH: number): number {
  const root = ledgerPaths(stateRoot, p).run;
  let n = 0;
  for (const d of existsSync(root) ? readdirSync(root) : []) {
    try { if (now.getTime() - statSync(join(root, d)).mtimeMs > keepH * 3_600_000) { rmSync(join(root, d), { recursive: true, force: true }); n += 1; } } catch { /* raced */ }
  }
  return n;
}

export const liaisonMapAt = (repoRoot = REPO_ROOT): LiaisonMap | null => loadLiaisonMap(join(repoRoot, 'graphs/policies/liaison-map.yaml'));
