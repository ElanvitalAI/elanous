// SIM-WORLD supervisors — RELEASE-LINE-SINGLE-SOURCE (0.4.5 P0 · 대표 12-04 17:46 «판을 올리고 나서 다 한 번에 일괄 수정 — 퀵이든 정식이든
// 매뉴얼이든 분산되어 있으면 놓친다»). One bump through the one source (the board record) and every consumer moves with no
// other edit: the fleet conductor's boards (kit/fleet-conductor/release-line.ts fleetBoards · lookahead from the REAL policy
// file) · work next (working board) · the checklist CLI default · ops heal improvement cells · tab utilization · the pulse
// resolver · `eln release line` (current · next · last released) · a `{board.next:N}` token.
// Three bump doors, by seed: the release graph's publish flip (daily/quick — the same flip step) · the hand bump
// (`eln release current set`) · a quick run's flip straight after a hand cut. Expectations are literals (rule 11).
// No real ledger/config is opened: the config-dir override and ELANOUS_STATE_DIR point into ctx.universeRoot; ELANOUS_REPO is
// cleared so no operating release branch can answer a cut question.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { checklistVersion } from '../../../cli/release-checklist-read-cli.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetBoards } from '../../../kit/fleet-conductor/release-line.js';
import { tabUtilizationVersion } from '../../../loops/tab-utilization-cli.js';
import { resolveCurrentVersion } from '../../../ops-dashboard/current-version.js';
import { healImprovementVersion } from '../../../ops/heal-cli.js';
import { boardVersion } from '../../../release-loop/board-version.js';
import { flipBoardAfterPublish, setBoard } from '../../../release-loop/current-board.js';
import { releaseLine, resolveBoardTokensLive } from '../../../release-loop/release-line.js';
import { nextReleaseAfter } from '../../../release-loop/release-next.js';
import { workingBoardVersion } from '../../../release-loop/working-version.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const FROM = '0.4.5';
const TO = '0.4.6';
const NEXT_AFTER_TO = ['0.4.7', '0.4.8'];
type Door = 'graph-flip' | 'hand-set' | 'quick-flip';
const DOORS: readonly Door[] = ['graph-flip', 'hand-set', 'quick-flip'];

/** The REAL policy file, loaded (board tokens resolved) the way the conductor loads it each tick. */
const policy = () => loadFleetConductorPolicy();

/** Every consumer, read now. */
function consumers(root: string): Record<string, string> {
  const line = releaseLine(2);
  return {
    fleetConductor: fleetBoards(policy().board.lookahead).join(','),
    workNext: workingBoardVersion(),
    steward: boardVersion(),
    checklistDefault: checklistVersion(undefined, {}),
    opsHeal: healImprovementVersion(),
    tabUtilization: tabUtilizationVersion({}),
    pulse: resolveCurrentVersion({ hqRoot: join(root, 'hq'), ledgerRoot: root }).version,
    lineCurrent: line.current,
    lineWorking: line.working,
  };
}
const disagree = (r: Record<string, string>, v: string): string | null => {
  const bad = Object.entries(r).filter(([, x]) => x !== v);
  return bad.length ? bad.map(([k, x]) => `${k}=${x}`).join(' · ') : null;
};

async function bumpScene(ctx: SimWorldScenarioContext, seed: number): Promise<SimWorldScenarioOutcome | null> {
  const door = DOORS[((seed % 3) + 3) % 3]!;
  const root = join(ctx.universeRoot, `line-${ctx.engine}-s${seed}`);
  mkdirSync(join(root, 'hq'), { recursive: true });
  const prev = { override: getElanousConfigDirOverride(), state: process.env.ELANOUS_STATE_DIR, repo: process.env.ELANOUS_REPO, tab: process.env.ELANOUS_TAB_UTILIZATION_VERSION };
  setElanousConfigDir(root, 'programmatic');
  process.env.ELANOUS_STATE_DIR = root;
  delete process.env.ELANOUS_REPO; delete process.env.ELANOUS_TAB_UTILIZATION_VERSION;
  try {
    writeFileSync(join(root, 'config.json'), `${JSON.stringify({ release: { graph: { mode: 'live' } } })}\n`);
    setBoard({ to: FROM, by: 'SIM', cause: 'scene start', ledgerRoot: root });
    const before = consumers(root);
    if (disagree(before, FROM)) return fail('before', `seed ${seed}: ${disagree(before, FROM)}`);

    // the bump — through the one source only
    if (door === 'hand-set') setBoard({ to: TO, by: 'OP', cause: 'manual bump (sim)', ledgerRoot: root });
    else {
      if (door === 'quick-flip') { mkdirSync(join(root, 'release', FROM), { recursive: true }); writeFileSync(join(root, 'release', FROM, 'cut.sha'), `${'a'.repeat(40)}\n`); }
      mkdirSync(join(root, 'release', FROM), { recursive: true });
      writeFileSync(join(root, 'release', FROM, 'release.json'), JSON.stringify({ version: FROM, publishedAt: '2026-12-04T21:00:00.000Z' }));
      const r = flipBoardAfterPublish({ published: FROM, to: nextReleaseAfter(FROM).version, by: `release-graph:${FROM}`, ledgerRoot: root });
      if (r.kind !== 'flipped') return fail('flip', `seed ${seed} ${door}: ${r.kind}`);
    }

    const after = consumers(root);
    if (disagree(after, TO)) return fail('after', `seed ${seed} ${door}: ${disagree(after, TO)}`);
    const line = releaseLine(2);
    if (line.next.map((n) => n.version).join(',') !== NEXT_AFTER_TO.join(',')) return fail('next', `seed ${seed}: next=${line.next.map((n) => n.version).join(',')}`);
    if (door !== 'hand-set' && line.lastReleased !== FROM) return fail('released', `seed ${seed} ${door}: lastReleased=${line.lastReleased}`);
    const tokens = resolveBoardTokensLive({ boards: ['{board.working}', '{board.next:2}'], note: 'on {board.current}' });
    if (tokens.boards.join(',') !== [TO, ...NEXT_AFTER_TO].join(',') || tokens.note !== `on ${TO}`) return fail('tokens', `seed ${seed}: ${JSON.stringify(tokens)}`);
    ctx.recorder.event('release-line:bump', { seed, door, before: FROM, after: TO, consumers: Object.keys(after).length });
    return null;
  } finally {
    resetElanousConfigDir(); if (prev.override) setElanousConfigDir(prev.override, 'programmatic');
    const put = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    put('ELANOUS_STATE_DIR', prev.state); put('ELANOUS_REPO', prev.repo); put('ELANOUS_TAB_UTILIZATION_VERSION', prev.tab);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-LINE-BUMP',
    title: 'one bump 0.4.5 → 0.4.6 through the board record (graph flip · hand set · quick flip) → fleet conductor policy · work next · checklist default · ops heal · tab utilization · pulse · release line all see 0.4.6 with no other edit',
    async run(ctx) {
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const out = await bumpScene(ctx, seed);
        if (out) return out;
      }
      return { ok: true };
    },
  },
];
