// GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF (0.4.17 P0 · Claude OP 12-16 02:2x).
// 12-16 01:55 KST the fleet conductor wrote `mission-harvest-landed pr=46681` for mission 47735931 (goal MISSION-HARVEST-RERUN-OUTPUT,
// registered under the cell MISSION-AUTO-HARVEST by a launcher that fell back to it): #46681 was the CELL's PR, merged 12-15 20:50
// before the mission ran, so the mission's commit fd1fe713 was never pushed and its work was dropped without a word.
// The scene runs the REAL register door and the REAL fleet conductor harvest node (nodeHarvest → harvestAdopted → shipPending) with the
// REAL landing read (liveMissionInMain: git fetch from the mission checkout · git fetch main · ancestry · patch-id · cherry) and the REAL
// main subjects reader over REAL git repos in a temp dir. Faked: only the edges — ssh (a local hop into a fake host home; one host
// refuses), the mission status on the host, and the HQ ship step as one port (shipToHq = fetch · push · gh pr create, SPOT-SHIP-VIA-HQ's
// live port; here it records the PR or refuses every try for one mission). Never a decision.
//   C1 / U1  the 12-16 shape: the cell already has a merged PR (#951000) in main, the mission's commit is not → it ships (one PR, from
//            its checkout) and no `mission-harvest-landed` is written · the same commit read again after its squash landed (#951001,
//            main moved on past the fork) → landed by patch-id with that PR
//   C1       a mission whose commit main already carries as a squash twin → not opened · `mission-harvest-landed` names via patch-id,
//            the main commit and its squash number · a mission whose head main fast-forwarded to → landed by ancestry
//   C2       a mission whose commit is not in main and whose ship fails every try (the remote refuses) → after ship.retry_max a
//            «stranded mission result» mail to the registering seat with host · branch · commit · `mission-harvest-stranded` — never
//            landed · the mail is sent once (a later tick does not repeat it) · a landing read that fails (the host refuses ssh) is
//            unread (read again next tick) — never landed, never shipped
//   r1 (#46776) a mission whose change main carries only up to whitespace («hello world» vs «helloworld» · `--stable`/cherry would
//            call it the same patch) ships · a mission of two commits of which main carries one ships (missing 1)
//   E1       a mission registered under a cell whose goal differs → its PR uses the cell heading, its body names both, and every harvest
//            event names goal and cell
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem } from '../../../release-loop/checklist.js';
import { liveMainSubjects, liveMissionInMain, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../../../kit/fleet-conductor/mission-harvest.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.17';
const CELL = 'SIM-HLC-CELL';          // the 12-16 cell: an old merged PR in main
const GOAL = 'SIM-HLC-GOAL';          // the goal the mission really builds (E1)
const TWIN = 'SIM-HLC-TWIN';          // its commit already in main as a squash twin
const FF = 'SIM-HLC-FF';              // its head already in main (fast-forward)
const STRAND = 'SIM-HLC-STRANDED';    // not in main · every ship refused
const DOWN = 'SIM-HLC-HOST-DOWN';     // the landing read fails (ssh refused)
const WS = 'SIM-HLC-WHITESPACE';      // main carries the change only up to whitespace (#46776 r1 must)
const PARTIAL = 'SIM-HLC-PARTIAL';    // two commits · main carries one
const CELLS = [CELL, TWIN, FF, STRAND, DOWN, WS, PARTIAL];
const MID: Record<string, string> = Object.fromEntries(CELLS.map((c, i) => [c, `${String(i + 21).padStart(8, '0')}-aaaa-4bbb-8ccc-${String(i + 21).padStart(12, '0')}`]));
const HOST: Record<string, string> = { [DOWN]: 'worker-down' };
const PR: Record<string, number> = { [CELL]: 951101, [STRAND]: 951104, [WS]: 951106, [PARTIAL]: 951107 };

type Ev = { missing?: number | null; kind?: string; goal?: string; cell?: string; via?: string; pr?: number | null; main?: string | null; head?: string | null; cellPr?: number | null; why?: string; host?: string; seat?: string; mailed?: boolean };

export async function landedByCommitScene(root: string) {
  const before = getElanousConfigDirOverride(); const beforeSource = getElanousConfigDirOverrideSource();
  const track = process.env.ELANOUS_TRACK;
  setElanousConfigDir(root);
  process.env.ELANOUS_TRACK = 'OP';
  try {
    for (const id of CELLS) addItem(V, { id, title: `${id} title`, owner: 'OP', priority: 'P0', dispatchKind: 'code', doneCriterion: `${id} works`, contract: simCellContract(id) });
    const base0 = loadFleetConductorPolicy();
    const G = join(root, 'git'); const remote = join(G, 'remote.git'); const seed = join(G, 'seed'); const hq = join(G, 'hq'); const home = join(root, 'host-home');
    const git = (cwd: string, ...args: string[]): string => {
      const r = spawnSync('git', ['-c', 'user.email=sim@sim.invalid', '-c', 'user.name=sim', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return String(r.stdout).trim();
    };
    const write = (cwd: string, file: string, text: string) => { mkdirSync(join(cwd, file, '..'), { recursive: true }); writeFileSync(join(cwd, file), text); };
    // main: a base, then the cell's OLD merged PR (the false proof of 12-16)
    for (const d of [remote, seed, home]) mkdirSync(d, { recursive: true });
    git(remote, 'init', '-q', '--bare', '-b', base0.ship.base);
    git(seed, 'init', '-q', '-b', base0.ship.base);
    write(seed, 'src/a.ts', 'export const a = 1;\n'); write(seed, 'src/b.ts', 'export const b = 1;\n'); write(seed, 'src/c.ts', 'export const c = 1;\n');
    write(seed, 'src/ws.ts', "export const s = 'hello';\n");
    git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'base');
    write(seed, 'src/cell.ts', 'export const cell = 1;\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', `[OP] p0 ${CELL} — the cell's earlier work (#951000)`);
    git(seed, 'remote', 'add', base0.ship.remote, remote); git(seed, 'push', '-q', base0.ship.remote, `HEAD:${base0.ship.base}`);
    const fork = git(seed, 'rev-parse', 'HEAD');
    // the missions' checkouts on the host (fake home): each a clone at the fork with its own commit on its branch
    const checkout = (cell: string): string => `fleet-work/wt/${cell.toLowerCase()}`;
    const branch = (cell: string): string => `OP/${cell.toLowerCase()}`;
    const changes: Record<string, Array<[string, string]>> = { [CELL]: [['src/a.ts', 'export const a = 2; // rerun output removed first\n']], [TWIN]: [['src/b.ts', 'export const b = 2;\n']],
      [FF]: [['src/ff.ts', 'export const ff = 1;\n']], [STRAND]: [['src/c.ts', 'export const c = 2;\n']], [DOWN]: [['src/down.ts', 'export const down = 1;\n']],
      [WS]: [['src/ws.ts', "export const s = 'hello world';\n"]], [PARTIAL]: [['src/p1.ts', 'export const p1 = 1;\n'], ['src/p2.ts', 'export const p2 = 1;\n']] };
    const change: Record<string, [string, string]> = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v[0]!]));
    const heads: Record<string, string> = {};
    for (const cell of CELLS) {
      const dir = join(home, checkout(cell));
      git(home, 'clone', '-q', '-o', base0.ship.remote, remote, dir);
      git(dir, 'checkout', '-q', '-b', branch(cell));
      for (const [file, text] of changes[cell]!) { write(dir, file, text); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', `[OP] ${cell === CELL ? GOAL : cell} — mission work (${file})`); }
      heads[cell] = git(dir, 'rev-parse', 'HEAD');
    }
    // main moves on: an unrelated landing · TWIN's change lands as a squash twin (#951002) · FF's head is fast-forwarded in
    write(seed, 'src/other.ts', 'export const other = 1;\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', '[TC] p1 SIM-OTHER — unrelated (#951003)');
    write(seed, change[TWIN]![0], change[TWIN]![1]); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', `[OP] p0 ${TWIN} — landed by another hand (#951002)`);
    write(seed, 'src/ws.ts', "export const s = 'helloworld';\n"); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', '[TC] p1 SIM-GLUED — the same line, no space (#951006)');
    write(seed, change[PARTIAL]![0], change[PARTIAL]![1]); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', `[OP] p0 ${PARTIAL} — its first commit only (#951007)`);
    git(seed, 'push', '-q', base0.ship.remote, `HEAD:${base0.ship.base}`);
    git(join(home, checkout(FF)), 'push', '-q', base0.ship.remote, `${heads[FF]}:refs/heads/ff-tmp`);
    git(seed, 'fetch', '-q', base0.ship.remote, 'ff-tmp'); git(seed, 'merge', '-q', '--no-edit', 'FETCH_HEAD'); git(seed, 'push', '-q', base0.ship.remote, `HEAD:${base0.ship.base}`);
    // HQ's checkout (the ship cwd) — cloned BEFORE main moved on is not needed: the landing read fetches main itself
    git(G, 'clone', '-q', '-o', base0.ship.remote, remote, hq);
    // the ssh edge: «ssh [opts] <host> <command>» runs the command in the fake host home · worker-down refuses
    const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
    const ssh = join(bin, 'fake-ssh.sh');
    writeFileSync(ssh, [
      '#!/bin/sh',
      'home="$1"; shift',
      'while [ $# -gt 0 ]; do case "$1" in -o|-p|-i|-l|-F) shift 2;; -*) shift;; *) break;; esac; done',
      'host="$1"; shift',
      '[ "$host" = worker-down ] && { echo "ssh: connect to host worker-down port 22: Connection refused" >&2; exit 255; }',
      '[ $# -eq 0 ] && exit 0',
      'cd "$home" && exec sh -c "$*"', ''].join('\n'));
    chmodSync(ssh, 0o755);
    const policy = { ...base0, ship: { ...base0.ship, cwd: hq, gitSsh: `sh ${ssh} ${home}` } };

    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const mp = loadMissionHarvestPolicy();
    const t0 = Date.parse('2026-12-15T16:00:00Z');
    const registered = CELLS.map(cell => registerSupervisorMission(dir, mp, {
      missionId: MID[cell]!, host: HOST[cell] ?? 'worker-a', cell, version: V, priority: 'P0', title: `${cell} title`, branch: branch(cell),
      checkout: `~/${checkout(cell)}`, base: mp.base, seat: 'OP', claim: false, ...(cell === CELL ? { goal: GOAL } : {}) }, new Date(t0)).ok);

    const shipped: Array<{ goal: string; title: string; body: string; head: string }> = [];
    const mails: Array<{ key: string; from: string; to: string; body: string }> = [];
    const ports = {
      hosts: () => ['worker-a', 'worker-down'],
      readBatch: () => null,
      readMission: () => ({ status: 'done' as const, summary: 'mission done · committed', agent: 'codex', tried: [{ body: 'codex', class: 'completed', why: 'completed', code: 0, items: 9, output: true }] }),
      // the branch read over ssh (live: rev-list --count base..branch ⊕ rev-parse) — the same git, in the fake host home
      missionPushCheck: () => ({ ok: true }), missionBranch: (_h: string, co: string, br: string, b: string) => {
        const cwd = join(home, co.replace(/^~\//, ''));
        return { ahead: Number(git(cwd, 'rev-list', '--count', `${b}..${br}`)), head: git(cwd, 'rev-parse', '--verify', `${br}^{commit}`) };
      },
      mainSubjects: (n: number) => liveMainSubjects(hq, policy, n),
      missionInMain: (i: Parameters<NonNullable<ConductorPorts['missionInMain']>>[0]) => liveMissionInMain(i, policy, hq),
      openPrForBranch: () => null,
      // the gh edge: the PR create · STRAND's push is refused by the remote on every try
      shipToHq: (i: { goalId: string; title: string; body: string; repo?: string }) => {
        if (i.goalId === STRAND) return { ok: false as const, detail: 'push: ! [remote rejected] (pre-receive hook declined)' };
        const head = git(join(home, (i.repo ?? '').replace(/^~\//, '')), 'rev-parse', 'HEAD');
        shipped.push({ goal: i.goalId, title: i.title, body: i.body, head });
        return { ok: true as const, pr: PR[i.goalId]!, head };
      },
      pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
      boardList: () => [], boardSet: () => true,
      mail: (key: string, from: string, to: string, body: string) => { mails.push({ key, from, to, body }); return true; },
    } as unknown as ConductorPorts;
    const deps = (now: number, run: string): ConductorDeps => ({ now: new Date(now), dir, runId: run, policy, ports, missionHarvest: mp, pregateClock: () => 0 });
    for (let i = 0; i <= policy.ship.retryMax; i++) { nodeHarvest(deps(t0 + (10 + i) * 60_000, `sim-hlc-${i + 1}`)); await nodeShipRound(deps(t0 + (10 + i) * 60_000, `sim-hlc-${i + 1}`)); }

    // U1 second half: the shipped commit lands as a squash (#951001) while main moves on — the same commit read again is landed
    const before951001 = liveMissionInMain({ host: 'worker-a', checkout: `~/${checkout(CELL)}`, branch: branch(CELL), head: heads[CELL]!, batch: `mission-${MID[CELL]}`, scan: mp.landedScan }, policy, hq);
    write(seed, 'src/more.ts', 'export const more = 1;\n'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', '[TC] p1 SIM-MORE — unrelated (#951005)');
    write(seed, change[CELL]![0], change[CELL]![1]); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', `[OP] p0 ${GOAL} — rerun output (#951001)`);
    git(seed, 'push', '-q', base0.ship.remote, `HEAD:${base0.ship.base}`);
    const squashed = git(seed, 'rev-parse', 'HEAD');
    const after951001 = liveMissionInMain({ host: 'worker-a', checkout: `~/${checkout(CELL)}`, branch: branch(CELL), head: heads[CELL]!, batch: `mission-${MID[CELL]}`, scan: mp.landedScan }, policy, hq);

    const l = readLedger({ dir });
    const events = (existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8') : '').split('\n').filter(Boolean).map(x => JSON.parse(x) as Ev);
    const of = (kind: string, cell: string) => events.filter(e => e.kind === kind && e.cell === cell);
    const twinMain = git(hq, 'log', '--first-parent', '--format=%H', '-n', '1', '--grep', '#951002', `${policy.ship.remote}/${policy.ship.base}`);
    const leftRefs = git(hq, 'for-each-ref', '--format=%(refname)', `${policy.ship.fetchRefPrefix}landed/`);
    return {
      observed: {
        registered,
        landedEvents: events.filter(e => e.kind === 'mission-harvest-landed').map(e => `${e.cell} · ${e.goal} · ${e.via} · ${e.main?.slice(0, 12) ?? null} · #${e.pr ?? null} · head ${e.head?.slice(0, 12)}`).sort(),
        incident: {
          landed: of('mission-harvest-landed', CELL).length,
          ship: of('mission-harvest-ship', CELL).map(e => `${e.goal} · ${e.cell} · head ${e.head?.slice(0, 12)} · cellPr #${e.cellPr ?? null}`),
          shipped: shipped.filter(s => s.goal === CELL).map(s => `${s.title} · head ${s.head.slice(0, 12)} · ${s.body.split('\n').slice(0, 2).join(' / ')}`),
          adopted: of('mission-harvest-adopted', CELL).map(e => `${e.goal} · ${e.cell}`),
          status: `${l.goals[CELL]?.status ?? null} · #${l.goals[CELL]?.pr ?? null}`,
        },
        relanding: { before: before951001, after: after951001 },
        twin: l.goals[TWIN]?.why ?? null, ff: l.goals[FF]?.why ?? null,
        stranded: {
          landed: of('mission-harvest-landed', STRAND).length,
          events: of('mission-harvest-stranded', STRAND).map(e => `${e.goal} · ${e.host} · head ${e.head?.slice(0, 12)} · ${e.seat} · mailed ${e.mailed}`),
          mails: mails.filter(m => m.key.startsWith('mission-stranded:')).map(m => `${m.from} → ${m.to} · ${m.body.includes(heads[STRAND]!) && m.body.includes('worker-a:') && m.body.includes(branch(STRAND)) ? 'host·branch·commit named' : m.body.slice(0, 200)}`),
          status: l.goals[STRAND]?.status ?? null,
        },
        down: {
          landed: of('mission-harvest-landed', DOWN).length, shipped: shipped.filter(s => s.goal === DOWN).length,
          unread: [...new Set(of('mission-harvest-unread', DOWN).map(e => (e.why ?? '').replace(/:.*$/, '')))],
          status: l.goals[DOWN]?.status ?? null,
        },
        edges: {
          ws: [...of('mission-harvest-ship', WS).map(e => `ship missing ${e.missing}`), ...of('mission-harvest-landed', WS).map(() => 'landed')],
          partial: [...of('mission-harvest-ship', PARTIAL).map(e => `ship missing ${e.missing}`), ...of('mission-harvest-landed', PARTIAL).map(() => 'landed')],
          shipped: shipped.filter(s => s.goal === WS || s.goal === PARTIAL).map(s => s.goal).sort(),
        },
        leftRefs,
      },
      expected: {
        registered: CELLS.map(() => true),
        landedEvents: [
          `${FF} · ${FF} · ancestor · ${heads[FF]!.slice(0, 12)} · #null · head ${heads[FF]!.slice(0, 12)}`,
          `${TWIN} · ${TWIN} · patch-id · ${twinMain.slice(0, 12)} · #951002 · head ${heads[TWIN]!.slice(0, 12)}`,
        ],
        incident: {
          landed: 0,
          ship: [`${GOAL} · ${CELL} · head ${heads[CELL]!.slice(0, 12)} · cellPr #951000`],
          shipped: [`SIM-HLC-CELL title · head ${heads[CELL]!.slice(0, 12)} · 칸: SIM-HLC-CELL / 골: SIM-HLC-GOAL`],
          adopted: [`${GOAL} · ${CELL}`],
          status: `done · #${PR[CELL]}`,
        },
        relanding: { before: { landed: false, missing: 1 }, after: { landed: true, via: 'patch-id', main: squashed, pr: 951001 } } as Record<string, unknown>,
        twin: `not opened: the mission's commit ${heads[TWIN]!.slice(0, 12)} is in main as ${twinMain.slice(0, 12)} (#951002) · patch-id` as string | null,
        ff: `not opened: the mission's commit ${heads[FF]!.slice(0, 12)} is in main · ancestor` as string | null,
        stranded: {
          landed: 0,
          events: [`${STRAND} · worker-a · head ${heads[STRAND]!.slice(0, 12)} · OP · mailed true`],
          mails: [`${policy.cards.from} → OP · host·branch·commit named`],
          status: 'card' as string | null,
        },
        down: { landed: 0, shipped: 0, unread: ['landing read · branch fetch'], status: 'placed' as string | null },
        edges: { ws: ['ship missing 1'], partial: ['ship missing 1'], shipped: [PARTIAL, WS] },
        leftRefs: '',
      },
    };
  } finally {
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MISSION-HARVEST-LANDED-BY-COMMIT-PROOF',
  title: 'A harvested mission is «landed» only when its own commit (or its patch-id) is in main — the cell\'s old PR is no proof; an unshippable result is raised to its seat',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `mission-landed-s${ctx.seed}-`));
    try {
      const { observed, expected } = await landedByCommitScene(root);
      ctx.recorder.event('mission.harvest-landed-by-commit', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify(observed[k])} (want ${JSON.stringify(expected[k])})`).join(' · ').slice(0, 1800) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
