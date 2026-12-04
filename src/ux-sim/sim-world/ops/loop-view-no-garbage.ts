// LOOP-VIEW-NO-GARBAGE (대표 12-04 09:53 «loop view 가 기존 가비지가 남는 것은 구조 문제»).
// Seen on the cloud HQ 12-04 09:52: 22 loop-view holders for 12 agents (×3 for five agents) — two older rails left their views
// running on old installs with no journal row, together ~750% CPU.
// Done-when: after a rail (views on an older install's bin/elanous.mjs) the reconcile plan leaves 0 old-install views, and a
//   second plan over the result changes nothing.
// Done-when: `els loop open` twice for the same agent → one pane (the second plan opens nothing and keeps the first pane).
// Done-when: two current views of one agent in its space → the extra one is closed.
// Done-when (Linux): a live holder residue no journal row claims (real process · real socket · meta older than a minute) is
//   ended by the orphan sweep; a younger one and a pid running another command are left alone.
// Not covered: the els server's own close path (the sweep hook is wired in src/els/server.ts onPaneClosed) and CPU numbers.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holderMetaPath, holderSocketPath, holdersDir, saveHolderMeta, sweepOrphanHolderResidue } from '../../../els/holder.js';
import { keptLoopViewPane, loopViewPaneBin, planLoopViewTabs, type ElsPaneLike } from '../../../loop-agent/v3/loop-view.js';
import type { SimWorldScenario } from '../types.js';

const OLD_BIN = '/opt/elanous/versions/0.4.3-dev.0-old/node_modules/elanous/bin/elanous.mjs';
const MID_BIN = '/opt/elanous/versions/0.4.5-dev.0-mid/node_modules/elanous/bin/elanous.mjs';
const NEW_BIN = '/opt/elanous/versions/0.4.5-dev.0-new/node_modules/elanous/bin/elanous.mjs';

type Pane = ElsPaneLike & { pane: string };
const view = (pane: string, agent: string, ws: string, bin: string): Pane =>
  ({ pane, tab: `t-${pane}`, workspace: ws, address: `hq:${ws}/t-${pane}/${pane}`, command: ['/usr/bin/bun', bin, 'loop', 'view', agent, '--state-root', '/s'] });

/** Apply a plan to the fake els world the way the reconciler does: close the tabs, then open the views on NEW_BIN. */
function apply(panes: Pane[], plan: ReturnType<typeof planLoopViewTabs>, seq: { n: number }): Pane[] {
  const closed = new Set(plan.close.map(c => c.tab));
  const next = panes.filter(p => !closed.has(p.tab ?? ''));
  for (const o of plan.open) next.push(view(`pnew${++seq.n}`, o.agent, o.ws, NEW_BIN));
  return next;
}

const sleepMs = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-VIEW-NO-GARBAGE',
  title: 'Loop views: one per agent on the current install · rail leaves no old views · orphan holders are reaped',
  async run(ctx) {
    const known = new Map([['steward-mail', 'COS'], ['judge-butler', 'JUDGE-BUTLER'], ['train-manager', 'TRAIN-MANAGER']]);
    const decls = [{ agent: 'steward-mail', ws: 'OP' }, { agent: 'judge-butler', ws: 'SUP' }, { agent: 'train-manager', ws: 'SUP' }];
    const seq = { n: 0 };

    // ① rail: the 12-04 shape — each agent has views from two older installs, one agent also a same-install duplicate.
    let world: Pane[] = [
      view('p1', 'steward-mail', 'OP', OLD_BIN), view('p2', 'steward-mail', 'OP', MID_BIN),
      view('p3', 'judge-butler', 'SUP', OLD_BIN), view('p4', 'judge-butler', 'SUP', MID_BIN), view('p5', 'judge-butler', 'SUP', MID_BIN),
      view('p6', 'train-manager', 'SUP', OLD_BIN),
    ];
    const railPlan = planLoopViewTabs(decls, { panes: world }, known, { currentBin: NEW_BIN });
    world = apply(world, railPlan, seq);
    const oldLeft = world.filter(p => loopViewPaneBin(p.command) !== NEW_BIN).length;
    const settle = planLoopViewTabs(decls, { panes: world }, known, { currentBin: NEW_BIN });
    const perAgent = [...known.keys()].map(a => world.filter(p => p.command?.includes(a)).length);
    ctx.recorder.event('loop-view-rail', { railPlan, oldLeft, settle, perAgent });
    if (oldLeft !== 0) return { ok: false, reason: 'old-install loop views survive a rail', diff: `oldLeft=${oldLeft}` };
    if (settle.open.length || settle.close.length) return { ok: false, reason: 'reconcile is not idempotent after a rail', diff: JSON.stringify(settle) };
    if (perAgent.some(n => n !== 1)) return { ok: false, reason: 'not exactly one view per agent after a rail', diff: JSON.stringify(perAgent) };

    // ② open twice: the second `els loop open` plans nothing and points at the first pane (focus, not a new pane).
    let one: Pane[] = [];
    const first = planLoopViewTabs([{ agent: 'steward-mail', ws: 'OP' }], { panes: one }, known, { currentBin: NEW_BIN });
    one = apply(one, first, seq);
    const second = planLoopViewTabs([{ agent: 'steward-mail', ws: 'OP' }], { panes: one }, known, { currentBin: NEW_BIN });
    one = apply(one, second, seq);
    const kept = keptLoopViewPane('steward-mail', 'OP', { panes: one }, NEW_BIN);
    ctx.recorder.event('loop-view-open-twice', { first, second, panes: one.length, kept: kept?.pane });
    if (one.length !== 1 || second.open.length || !kept || kept.pane !== one[0]!.pane)
      return { ok: false, reason: 'opening the same loop view twice does not end with one pane', diff: `panes=${one.length} second=${JSON.stringify(second)}` };

    // ③ same-install duplicate in its space → the extra is closed.
    const dup = planLoopViewTabs([{ agent: 'steward-mail', ws: 'OP' }], { panes: [view('pa', 'steward-mail', 'OP', NEW_BIN), view('pb', 'steward-mail', 'OP', NEW_BIN)] }, known, { currentBin: NEW_BIN });
    if (JSON.stringify(dup) !== JSON.stringify({ open: [], close: [{ tab: 't-pb', agent: 'steward-mail' }] }))
      return { ok: false, reason: 'a same-install duplicate is not closed', diff: JSON.stringify(dup) };

    // ④ orphan holder reap — a real process behind a real socket, no journal row (Linux proves identity by argv).
    if (process.platform !== 'linux') { ctx.recorder.event('loop-view-orphan-reap', { skipped: process.platform }); return { ok: true }; }
    const root = mkdtempSync(join(tmpdir(), 'lvng-'));
    const servers: Server[] = [];
    const kids: number[] = [];
    try {
      mkdirSync(holdersDir(root), { recursive: true, mode: 0o700 });
      const holder = async (paneId: string, command: string[], pid: number, ageSec: number): Promise<void> => {
        const sock = holderSocketPath(root, paneId);
        const srv = createServer(() => {}); servers.push(srv);
        await new Promise<void>((res, rej) => { srv.once('error', rej); srv.listen(sock, () => res()); });
        const meta = holderMetaPath(root, paneId);
        saveHolderMeta(meta, { paneId, ptyId: `h:${paneId}`, pid, cwd: root, command, title: paneId, socketPath: sock, startedAt: Date.now() - ageSec * 1000, cols: 80, rows: 24 });
        const t = (Date.now() - ageSec * 1000) / 1000;
        utimesSync(meta, t, t);
      };
      const orphanCmd = ['/bin/sleep', '301'];
      const orphan = spawn(orphanCmd[0]!, orphanCmd.slice(1), { stdio: 'ignore' }); kids.push(orphan.pid!);
      const young = spawn('/bin/sleep', ['302'], { stdio: 'ignore' }); kids.push(young.pid!);
      const other = spawn('/bin/sleep', ['303'], { stdio: 'ignore' }); kids.push(other.pid!);
      await sleepMs(100);
      await holder('porph', orphanCmd, orphan.pid!, 3600);            // old · unclaimed · same argv → reaped
      await holder('pyoung', ['/bin/sleep', '302'], young.pid!, 1);    // born a second ago → left alone
      await holder('preuse', ['/bin/sleep', '999'], other.pid!, 3600); // pid now runs another command → not signalled
      await holder('pclaim', ['/bin/sleep', '303'], other.pid!, 3600); // a journal row claims it → untouched
      const reaped = sweepOrphanHolderResidue(root, (paneId) => paneId === 'pclaim', { minAgeMs: 60_000 });
      for (let k = 0; k < 30 && alive(orphan.pid!); k++) await sleepMs(100);
      const facts = {
        reaped, orphanAlive: alive(orphan.pid!), orphanMeta: existsSync(holderMetaPath(root, 'porph')),
        youngAlive: alive(young.pid!), youngMeta: existsSync(holderMetaPath(root, 'pyoung')),
        otherAlive: alive(other.pid!), claimMeta: existsSync(holderMetaPath(root, 'pclaim')),
      };
      ctx.recorder.event('loop-view-orphan-reap', facts);
      if (facts.orphanAlive || facts.orphanMeta) return { ok: false, reason: 'an orphan holder no journal row claims survives the sweep', diff: JSON.stringify(facts) };
      if (!facts.youngAlive || !facts.youngMeta) return { ok: false, reason: 'the sweep touched a pane being born', diff: JSON.stringify(facts) };
      if (!facts.otherAlive || !facts.claimMeta) return { ok: false, reason: 'the sweep signalled a reused pid or a claimed pane', diff: JSON.stringify(facts) };
      return { ok: true };
    } finally {
      for (const s of servers) { try { s.close(); } catch { /* closed */ } }
      for (const pid of kids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
