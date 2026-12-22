// SIM-WORLD supervisors · RAIL-ACTOR-LEDGER (0.4.1 P0 · 대표 11-30 20:4x · 우산 STAGE-LEDGER-1TO1 · shared kit #41021). The REAL
// graphs/policies/stage-ledger/rail.yaml ⊕ the real `eln self-update` door (runUpdateThroughRailLedger → runUpdateForInstallation)
// on a throwaway install root drive every scene. The 11-30 17:29 case: mshq went back to 13:05 (cdcf0f8a830b) and no record said who.
//   RAIL-LEDGER-THREE-PATHS  — install (--dev) · rollback · self-update each leave ONE request ⊕ ONE result row with the actor
//                              (REL · RAIL-CANARY · human:<user> at a terminal) · the rollback really moves current and the
//                              ledger row names the build it moved to.
//   RAIL-LEDGER-NO-ACTOR     — a script with no actor asks for --rollback → refused (exit 2) · install.json and current
//                              untouched · one refused row · one incident rail-actor-missing:<host>:rollback owned by
//                              RELEASE-ROCKET (real kit/incident) whose liaison fan-out reaches RAIL-CANARY and OP · a second
//                              refusal merges (no second mail).
//   RAIL-LEDGER-RC           — the rail wrapper's rc is read from the ledger only: `eln rail run` (78 · 0) → `eln rail ledger
//                              --json` lastByKind.rail.rc = 78 then 0 · no actor → the command never runs (rc 78, refused) ·
//                              the situation board carries «마지막 설치 … 행위자 …».
// Seeds vary hosts, shas and order. Expectations are literals (rule 11).
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { liaisonBusFanout } from '../../../kit/incident/live.js';
import { eventOf, loadLiaisonMap, situationBlock } from '../../../kit/liaison/index.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { runUpdateThroughRailLedger, type SelfUpdateResult } from '../../../cli/self-update.js';
import { railLedgerRun, railLedgerView } from '../../../cli/rail-ledger-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seeds = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map(i => ctx.seed + i);
const done = (ctx: SimWorldScenarioContext, tag: string): SimWorldScenarioOutcome => { ctx.recorder.event(`sup:rail-ledger:${tag}`, { engine: ctx.engine, seeds: 5 }); return { ok: true }; };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const HOSTS = ['host-a', 'host-b', 'host-c', 'host-d', 'host-e'];
const sha = (seed: number, c: string): string => `${c}${(seed * 7919).toString(16).padStart(11, '0')}`.slice(0, 12);
const quiet = { log: () => {}, error: () => {} };

/** A throwaway install root: versions/<new> (current) ⊕ versions/<old> (previous) · both with an entry file. */
function installRoot(root: string, cur: string, prev: string): string {
  const ir = join(root, 'install');
  for (const v of [cur, prev]) {
    const bin = join(ir, 'versions', v, 'node_modules', 'elanous', 'bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'elanous.mjs'), '// sim entry\n');
    writeFileSync(join(ir, 'versions', v, 'install.json'), JSON.stringify({ version: '0.4.1', commit: v.slice(-12), versionDir: `versions/${v}` }));
  }
  symlinkSync(`versions/${cur}`, join(ir, 'current'));
  writeFileSync(join(ir, 'install.json'), JSON.stringify({ version: '0.4.1', commit: cur.slice(-12), versionDir: `versions/${cur}`, previous: `versions/${prev}`, channel: 'dev', source: join(root, 'no-checkout') }));
  return ir;
}

type Captured = Array<{ key: string; owner: string; severity: string }>;
const door = (root: string, host: string, env: Readonly<Record<string, string | undefined>>, tty: boolean, incidents: Captured) => ({
  stateRoot: root, host, env, terminal: { tty, user: 'simuser' }, incident: (i: { key: string; owner: string; severity: string }) => { incidents.push({ key: i.key, owner: i.owner, severity: i.severity }); },
});
const update = (opts: Parameters<typeof runUpdateThroughRailLedger>[0], root: string, ir: string, ledger: ReturnType<typeof door>): Promise<SelfUpdateResult> =>
  runUpdateThroughRailLedger(opts, { cliRoot: join(root, 'cli'), checkout: { installRoot: ir, out: quiet, notice: () => {}, alert: () => {}, kickDocsIndex: () => {} }, ledger });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-LEDGER-THREE-PATHS',
    title: 'install (--dev) · rollback · self-update → each ONE request ⊕ ONE result row with its actor · the rollback row names the build current moved to',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `three-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const host = HOSTS[seed % HOSTS.length]!; const cur = `0.4.1-dev.${sha(seed, 'a5')}`; const prev = `0.4.1-dev.${sha(seed, 'cd')}`;
        const ir = installRoot(root, cur, prev); const inc: Captured = [];
        const r1 = await update({ dev: true, from: join(root, 'no-checkout') }, root, ir, door(root, host, { ELANOUS_TRACK: 'REL', ELANOUS_WHY: `rail seed ${seed}` }, false, inc));
        const r2 = await update({ rollback: true }, root, ir, door(root, host, { ELANOUS_ACTOR: 'RAIL-CANARY', ELANOUS_WHY: 'seat-panes regressed' }, false, inc));
        const r3 = await update({ from: join(root, 'no-checkout') }, root, ir, door(root, host, {}, true, inc));
        if (!same([r1.exitCode, r2.exitCode, r3.exitCode], [2, 0, 2])) return fail('exit-codes', `seed ${seed}: ${r1.exitCode} ${r2.exitCode} ${r3.exitCode} · ${r2.reason}`);
        if (readlinkSync(join(ir, 'current')) !== `versions/${prev}`) return fail('rollback-did-not-move', `seed ${seed}: ${readlinkSync(join(ir, 'current'))}`);
        const rows = readRailRows(root);
        if (rows.length !== 6) return fail('row-count', `seed ${seed}: ${rows.length}`);
        const proj = projectRail(rows);
        const got = proj.entries.map(e => [e.kind, e.actor, e.host === host, e.rc, e.outcome]);
        if (!same(got, [['install', 'REL', true, 2, 'failed'], ['rollback', 'RAIL-CANARY', true, 0, 'ok'], ['self-update', 'human:simuser', true, 2, 'failed']])) return fail('entries', `seed ${seed}: ${JSON.stringify(got)}`);
        if (proj.lastByKind.rollback!.target !== `versions/${prev}` || proj.lastByKind.rollback!.why !== 'seat-panes regressed') return fail('rollback-row', `seed ${seed}: ${JSON.stringify(proj.lastByKind.rollback)}`);
        if (inc.length) return fail('incident-with-actor', `seed ${seed}: ${JSON.stringify(inc)}`);
      }
      return done(ctx, 'three-paths');
    },
  },
  {
    id: 'RAIL-LEDGER-NO-ACTOR',
    title: 'a script with no actor asks for --rollback → refused · install untouched · one refused row · one incident to RELEASE-ROCKET fanned out to RAIL-CANARY · OP · second refusal merges',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `noactor-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const host = HOSTS[(seed + 2) % HOSTS.length]!; const cur = `0.4.1-dev.${sha(seed, 'a5')}`; const prev = `0.4.1-dev.${sha(seed, 'cd')}`;
        const ir = installRoot(root, cur, prev);
        const before = readFileSync(join(ir, 'install.json'), 'utf8');
        // the real incident kit on this universe: owner mail ⊕ liaison fan-out captured (no live msg store)
        const mails: IncidentNotice[] = []; const lines: Array<{ to: string; key: string }> = [];
        const io: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { mails.push(n); },
          fanout: e => { liaisonBusFanout(root, e, { post: (to, l) => { if (!lines.some(x => x.key === l.key)) lines.push({ to, key: l.key }); } }); } };
        const ledger = { stateRoot: root, host, env: {}, terminal: { tty: false, user: 'cron' },
          incident: (i: { key: string; owner: string; severity: string; detail: string; refs: readonly string[] }) => { raise(io, { key: i.key, owner: i.owner, severity: i.severity, detail: i.detail, by: 'STAGE-LEDGER', refs: i.refs }, new Date(Date.parse('2026-11-30T17:29:00Z') + seed * 60_000)); } };
        const r = await runUpdateThroughRailLedger({ rollback: true }, { cliRoot: join(root, 'cli'), checkout: { installRoot: ir, out: quiet, notice: () => {} }, ledger });
        if (r.exitCode !== 2 || !r.reason.startsWith('rail ledger refused: no actor') || !r.reason.includes(`incident rail-actor-missing:${host}:rollback`)) return fail('not-refused', `seed ${seed}: ${r.exitCode} ${r.reason}`);
        if (readFileSync(join(ir, 'install.json'), 'utf8') !== before || readlinkSync(join(ir, 'current')) !== `versions/${cur}`) return fail('install-moved', `seed ${seed}`);
        const rows = readRailRows(root);
        if (!same(rows.map(x => [x.phase, x.path, x.actor, x.outcome]), [['request', 'rollback', 'NO-ACTOR', 'refused']]) || projectRail(rows).last!.actor !== null) return fail('refused-row', `seed ${seed}: ${JSON.stringify(rows)}`);
        const open = readIncidents(io).filter(i => i.state !== 'resolved');
        const liaison = loadLiaisonMap();
        const ev = liaison ? eventOf(liaison, `rail-actor-missing:${host}:rollback`) : null;
        const expectedOwner = ev?.owner ?? 'RELEASE-ROCKET';
        const expectedSubs = ev ? ev.subscribers.filter(s => s !== expectedOwner) : ['OP'];
        if (!same(open.map(i => [i.key, i.owner]), [[`rail-actor-missing:${host}:rollback`, expectedOwner]])) return fail('incident', `seed ${seed}: ${JSON.stringify(open.map(i => [i.key, i.owner]))}`);
        if (!same(mails.map(m => m.to), [expectedOwner]) || !same(lines.map(l => l.to), expectedSubs)) return fail('fanout', `seed ${seed}: mails ${JSON.stringify(mails.map(m => m.to))} lines ${JSON.stringify(lines.map(l => l.to))}`);
        await runUpdateThroughRailLedger({ rollback: true }, { cliRoot: join(root, 'cli'), checkout: { installRoot: ir, out: quiet, notice: () => {} }, ledger });
        if (mails.length !== 1 || readRailRows(root).length !== 2) return fail('second-refusal', `seed ${seed}: mails ${mails.length} rows ${readRailRows(root).length}`);
      }
      return done(ctx, 'no-actor');
    },
  },
  {
    id: 'RAIL-LEDGER-RC',
    title: '`eln rail run` 78 then 0 → `eln rail ledger --json` lastByKind.rail.rc 78 then 0 · no actor → the command never runs (78 refused) · situation board «마지막 설치 … 행위자»',
    async run(ctx) {
      for (const seed of seeds(ctx)) {
        const root = join(ctx.universeRoot, `rc-${ctx.engine}-${seed}`); mkdirSync(root, { recursive: true });
        const host = HOSTS[(seed + 1) % HOSTS.length]!; const ran: string[] = [];
        const base = { stateRoot: root, host, terminal: { tty: false, user: 'cron' }, err: () => {}, incident: () => {} };
        const view = (): { lastByKind: Record<string, { rc: number | null; actor: string | null }> } => { let j = ''; railLedgerView({ json: true }, { stateRoot: root, out: l => { j = l; } }); return JSON.parse(j); };
        const rcA = await railLedgerRun(['zsh', 'rail-next-template.sh', `r${seed}`], { ...base, env: { ELANOUS_ACTOR: 'cron:rail-regular-2h' }, spawn: a => { ran.push(a.join(' ')); return 78; } }, { pin: 'a'.repeat(40) });
        if (rcA !== 78 || view().lastByKind.rail!.rc !== 78) return fail('rc-78', `seed ${seed}: ${rcA} ${JSON.stringify(view().lastByKind.rail)}`);
        const rcB = await railLedgerRun(['zsh', 'rail-next-template.sh', `r${seed}b`], { ...base, env: { ELANOUS_ACTOR: 'OP' }, spawn: a => { ran.push(a.join(' ')); return 0; } }, { useDesired: true });
        if (rcB !== 0 || !same(view().lastByKind.rail, { ...view().lastByKind.rail, rc: 0, actor: 'OP' })) return fail('rc-0', `seed ${seed}: ${rcB} ${JSON.stringify(view().lastByKind.rail)}`);
        const rcC = await railLedgerRun(['zsh', 'rail-next-template.sh', 'x'], { ...base, env: {}, spawn: a => { ran.push(a.join(' ')); return 0; } }, { useDesired: true });
        if (rcC !== 78 || ran.length !== 2 || view().lastByKind.rail!.actor !== null) return fail('no-actor-ran', `seed ${seed}: rc ${rcC} ran ${ran.length}`);
        const dir = join(root, 'snapshots'); mkdirSync(dir, { recursive: true });
        writeSituation(root, { now: '2026-11-30T20:00:00Z', targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 3, greensLastHour: 1, land: null, hands: null, frozen: null, readyCells: 4, awaitingPregate: null }, dir);
        const lines = situationBlock(dir, null).split('\n');
        if (lines.length !== 2 || !lines[1]!.startsWith('마지막 설치 ') || !lines[1]!.includes(` ${host} rail refused · 행위자 없음`)) return fail('situation', `seed ${seed}: ${JSON.stringify(lines)}`);
      }
      return done(ctx, 'rc');
    },
  },
];
