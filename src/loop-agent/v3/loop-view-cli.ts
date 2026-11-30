// `eln loop view <agent|address>` — LOOP-AGENT-SPACE (대표 11-30 08:2x): one loop agent's live view (its els tab · `els loop open`).
// Collection = loop-view.ts collectLoopView · screen = tui/widgets/scenes/loop-agent-view.ts · terminal loop = tui/board-terminal.ts
// (the Release Board's). Refresh is event-driven: the agent home and the mail bell dir are watched; a slow timer (policy
// age_redraw_sec) keeps «N분 전» and «멈춤» true. Read-only: no tick, no ack, no cursor move.
import type { Command } from 'commander';
import { cardsRoot } from '../card.js';
import { liveStateRoot } from '../live.js';
import { collectLoopView, loadLoopViewPolicy, storeMailPort, type LoopMailPort, type LoopViewPolicy, type LoopViewSnapshot } from './loop-view.js';
import { renderLoopAgentView, renderLoopAgentViewNoData } from '../../tui/widgets/scenes/loop-agent-view.js';
import type { BoardTerminalSession } from '../../tui/board-terminal.js';
import type { OrgMap } from '../../org/org-map.js';

export interface LoopViewSessionInput {
  readonly target: string; readonly cardsRoot: string; readonly stateRoot: string; readonly policy: LoopViewPolicy;
  readonly mail: LoopMailPort | null; readonly msgPath?: string; readonly org?: OrgMap; readonly now?: () => Date;
}

/** One view session: the newest snapshot (or why there is none) and one frame per paint. Exported for the sims. */
export function loopViewSession(i: LoopViewSessionInput): BoardTerminalSession & { snapshot(): LoopViewSnapshot | null; error(): string | null } {
  let snap: LoopViewSnapshot | null = null;
  let err: string | null = null;
  const refresh = (): void => {
    try {
      snap = collectLoopView({ cardsRoot: i.cardsRoot, stateRoot: i.stateRoot, target: i.target, now: i.now?.() ?? new Date(), policy: i.policy, mail: i.mail,
        ...(i.org ? { org: i.org } : {}), ...(i.msgPath ? { msgPath: i.msgPath } : {}) });
      err = null;
    } catch (e) { err = e instanceof Error ? e.message : String(e); }
  };
  return {
    refresh,
    frame: (w, h) => (snap ? renderLoopAgentView(snap, w, h) : renderLoopAgentViewNoData(i.target, err ?? '읽는 중', w, h)),
    key: (data) => { if (data === 'q' || data === '\u0003' || data === '\u001b') return true; if (data === 'r') refresh(); return false; },
    snapshot: () => snap,
    error: () => err,
  };
}

export function registerViewCommand(loop: Command): void {
  loop.command('view <agent>').description('Live view of one loop agent (id · mail address · old address): status · liveness (stalled after N cadences) · KPI · recent actions · unread to it · sent by it · lessons — its els tab (`els loop open <agent>`) · read-only')
    .option('--once', 'Print one screen and exit (also when stdout is not a terminal)').option('--json', 'Print the snapshot as JSON')
    .option('--width <n>').option('--height <n>').option('--state-root <dir>', 'State root (default the instance state root)')
    .action(async (target: string, o: { once?: boolean; json?: boolean; width?: string; height?: string; stateRoot?: string }) => {
      let close = (): void => {};
      try {
        const policy = loadLoopViewPolicy();
        const { defaultMsgStorePath } = await import('../../msg/msg-path.js');
        const { openMsgStoreReadOnly } = await import('../../msg/msg-store.js');
        const { loadOrgMap } = await import('../../org/org-map.js');
        const msgPath = defaultMsgStorePath();
        let mail: LoopMailPort | null = null;
        try { const store = openMsgStoreReadOnly(msgPath); close = () => { try { store.close(); } catch { /* closed */ } }; mail = storeMailPort(store); } catch { /* «모름» in the view */ }
        const session = loopViewSession({ target, cardsRoot: cardsRoot(), stateRoot: o.stateRoot ?? liveStateRoot(), policy, mail, msgPath, org: loadOrgMap().org });
        const out = process.stdout;
        const width = o.width ? Number(o.width) : undefined; const height = o.height ? Number(o.height) : undefined;
        session.refresh();
        if (o.json) { const s = session.snapshot(); if (!s) throw new Error(session.error() ?? 'no snapshot'); console.log(JSON.stringify(s)); return; }
        if (o.once || !out.isTTY) {
          if (!session.snapshot()) { console.error(`loop view: ${session.error() ?? 'no snapshot'}`); process.exitCode = 1; return; }
          out.write(`${session.frame(width ?? out.columns ?? 120, height ?? out.rows ?? 40).join('\n')}\n`);
          return;
        }
        const { runBoardTerminal } = await import('../../tui/board-terminal.js');
        await runBoardTerminal(session, { ...(width ? { width } : {}), ...(height ? { height } : {}), tickMs: policy.ageRedrawSec * 1000, debounceMs: policy.debounceMs,
          watch: () => session.snapshot()?.watch ?? [],
          colorize: (l) => l.replace(/^✕.*$|(?<= )멈춤(?= )/u, m => `\x1b[31m${m}\x1b[39m`).replace(/^●/u, '\x1b[32m●\x1b[39m') });
      } catch (e) { console.error(`loop view: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; } finally { close(); }
    });
}
