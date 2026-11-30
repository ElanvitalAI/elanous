// SIM-WORLD supervisors · CUT-NEXT-BOARD (대표 11-30 06:3x «컷이 되자마자 다음 판 일을 해야 한다 · dev-bump 가 발행 뒤인 것은
// 컨셉이 맞지 않다»). The 11-30 shape: the 0.3.40 cut was done at 05:07, but the default board readers (checklist · work next
// default · steward · fed) stayed on 0.3.40 until publish (board flip) and the dev-bump (L-8, after publish).
// Per seed (ctx.seed … ctx.seed+4) one test universe (config-dir override — no operating ledger is opened): a literal
// [cut, next] pair (two pairs where next ≠ +1), schedule rows (cut due one minute ago · publish in 2 h), the board record on
// the cut version, one REAL release run ticked by the REAL executor with fake step processes (the fake cut writes only
// cut.sha — the hand-cut receipt — and publish exits 1):
//   before the cut          → activeBoardVersion() = cut
//   cut done (cut.sha only) → activeBoardVersion() = boardVersion() = next · working reason cut-done · board record still cut
//   dev-bump                → started right after cut-push, before publish starts (and before the publish time)
//   publish fails (rc 1)    → hard stop · no board flip · the default board stays next · dev-bump done
// Expectations are literals or come from how the world was built (rule 11).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { activeBoardVersion } from '../../../ops-dashboard/current-version.js';
import { boardVersion } from '../../../release-loop/board-version.js';
import { readBoardRecord, setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { createRun, loadRun, readLedger, releaseHome, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { liveWorkingVersion } from '../../../release-loop/working-version.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const PAIRS: ReadonlyArray<readonly [string, string]> = [['0.3.40', '0.4.1'], ['0.4.1', '0.4.2'], ['0.4.9', '0.4.10'], ['1.0.0', '1.0.1'], ['0.3.99', '0.4.1']];
const MIN = 60_000;

async function one(ctx: SimWorldScenarioContext, seed: number): Promise<{ ok: true; row: Record<string, unknown> } | { ok: false; why: string }> {
  const [cut, next] = PAIRS[((seed % 5) + 5) % 5]!;
  const root = join(ctx.universeRoot, `s${seed}`);
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  const t0 = Math.floor(Date.now() / MIN) * MIN;
  const iso = (m: number) => new Date(t0 + m * MIN).toISOString();
  writeSchedule(cut, { rehearsalAt: iso(-361), cutAt: iso(-1), publishAt: iso(119) }, 'SIM');
  writeSchedule(next, { rehearsalAt: iso(1079), cutAt: iso(1439), publishAt: iso(1559) }, 'SIM');
  setBoard({ to: cut, by: 'SIM', cause: `sim CUT-NEXT-BOARD s${seed}` });
  if (activeBoardVersion() !== cut) return { ok: false, why: `before cut: active ${activeBoardVersion()} ≠ ${cut}` };
  let now = new Date(t0);
  const started: string[] = [];
  const startedAt: Record<string, number> = {};
  const deps: ExecDeps = {
    now: () => now, stateRoot: root, mode: () => 'live', detect: async () => null, alive: () => false,
    probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({}), readLines: () => [], cells: async () => [], idleSeats: async () => [],
      landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
    start: (step, _cmd, log, rc) => {
      started.push(step.id); startedAt[step.id] ??= now.getTime();
      if (step.id === 'cut') { mkdirSync(releaseHome(cut), { recursive: true }); writeFileSync(join(releaseHome(cut), 'cut.sha'), `${'ab'.repeat(20)}\n`); }
      writeFileSync(log, 'sim\n'); writeFileSync(rc, step.id === 'publish' ? '1\n' : '0\n'); return 4242;
    },
    post: () => 'msg#0',
    planOptions: { seatState: root, repo: join(root, 'repo'), instanceRoot: root, cli: 'elanous' },
    readNextNotes: () => '## What you get\nsim\n',
  };
  createRun(root, { version: cut, quick: true, clock: { rehearsalAt: iso(-361), cutAt: iso(-1), publishAt: iso(119) } }, now);
  // the cut and what follows it, at the 2-min tick grain
  for (let m = 0; m <= 8; m += 2) { now = new Date(t0 + m * MIN); await tickRelease(cut, deps); }
  if (loadRun(root, cut)?.steps.cut?.status !== 'done') return { ok: false, why: `cut ${loadRun(root, cut)?.steps.cut?.status}` };
  const active = activeBoardVersion(); const board = boardVersion(); const wv = liveWorkingVersion();
  if (active !== next || board !== next) return { ok: false, why: `after cut: active ${active} · board ${board} ≠ ${next}` };
  if (wv.version !== next || wv.reason !== 'cut-done' || !wv.line.includes('cut.sha')) return { ok: false, why: `working ${wv.line}` };
  if (readBoardRecord()?.current !== cut) return { ok: false, why: `record ${readBoardRecord()?.current} moved before publish` };
  const di = started.indexOf('dev-bump'); const pi = started.indexOf('cut-push');
  if (di < 0 || pi < 0 || di < pi) return { ok: false, why: `dev-bump order ${started.join(',')}` };
  if (started.includes('publish')) return { ok: false, why: 'publish started before its time' };
  if (startedAt['dev-bump']! >= t0 + 119 * MIN) return { ok: false, why: 'dev-bump not before the publish time' };
  // publish time → publish exits 1
  for (const m of [120, 122, 124]) { now = new Date(t0 + m * MIN); await tickRelease(cut, deps); }
  const st = loadRun(root, cut)!;
  if (!started.includes('publish') || !st.hardStop) return { ok: false, why: `publish ${st.steps.publish?.status} · hardStop ${st.hardStop?.reason ?? 'none'}` };
  if (st.steps['board-flip']?.status === 'done' || readBoardRecord()?.current !== cut) return { ok: false, why: 'board flipped on a failed publish' };
  if (st.steps['dev-bump']?.status !== 'done') return { ok: false, why: `dev-bump ${st.steps['dev-bump']?.status}` };
  if (activeBoardVersion() !== next) return { ok: false, why: `after failed publish: active ${activeBoardVersion()} ≠ ${next}` };
  const kinds = readLedger(root, cut).map((r) => `${r.kind}:${r.step ?? ''}`);
  return { ok: true, row: { seed, cut, next, active, devBumpAfter: started.slice(0, di).filter((s) => s === 'cut-push').length, publishStop: st.hardStop.reason, startedDevBumpAt: kinds.indexOf('started:dev-bump') } };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const rows: Array<Record<string, unknown>> = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = (ctx.seed + k) >>> 0;
      const r = await one(ctx, seed);
      if (!r.ok) { ctx.recorder.event('cut-next-board', { rows }); return { ok: false, reason: 'cut-next-board', diff: `seed ${seed}: ${r.why}` }; }
      rows.push(r.row);
    }
  } finally { resetElanousConfigDir(); if (prev) setElanousConfigDir(prev, 'programmatic'); }
  ctx.recorder.event('cut-next-board', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CUT-NEXT-BOARD',
  title: 'cut done (cut.sha) → the default board (activeBoardVersion · boardVersion) = the next scheduled version before publish · dev-bump right after cut-push · a failed publish keeps the next board',
  run,
}];
