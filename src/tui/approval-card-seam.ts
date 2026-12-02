// APPROVAL-ONE-CARD-MANY-SURFACES — the TUI seam: inside an els pane (ELANOUS_ELS_PANE), every shell/graph approval prompt
// also opens one approval card (src/hitl/store.ts) so the desktop Agents row and Telegram can answer the same approval once.
// Outside an els pane the keyboard prompt is unchanged. Kept out of entry.ts (P0-ENTRY-TS-HOTSPOT-SEAM).
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { withApprovalCard, type LocalApprovalHandler } from '../hitl/approval-card-handler.js';
import { approvalCardDir, FileApprovalCardStore } from '../hitl/store.js';
import { maskApprovalCommandSecrets } from './seat-approval-policy.js';
import { requestTimeoutMs } from './shell-approval-session.js';

export interface PaneApprovalCardOptions {
  readonly local: LocalApprovalHandler;
  readonly cancelLocal: (callId: string) => void;
  readonly setStatus?: (line: string) => void;
  readonly timeoutMs?: number;
  readonly seat?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly stateRoot?: string;
}

export function paneApprovalCardHandler(opts: PaneApprovalCardOptions): LocalApprovalHandler {
  const pane = (opts.env ?? process.env).ELANOUS_ELS_PANE?.trim();
  if (!pane) return opts.local;
  let store: FileApprovalCardStore;
  try { store = new FileApprovalCardStore(approvalCardDir(opts.stateRoot ?? elanousStateRoot())); }
  catch { return opts.local; }
  return withApprovalCard({
    store, pane, ...(opts.seat ? { seat: opts.seat } : {}), local: opts.local, cancelLocal: opts.cancelLocal, ...(opts.setStatus ? { setStatus: opts.setStatus } : {}),
    ttlMs: (windowMs) => requestTimeoutMs(opts.timeoutMs, windowMs),
    title: (command, kind) => `${kind === 'bash' ? 'Run' : 'Approve graph step'}: ${maskApprovalCommandSecrets(command).replace(/\s+/g, ' ').trim()}`,
    log: (event, data) => { try { debug.log('hitl.card', event, data, event.endsWith('-failed') ? { level: 'warn' } : undefined); } catch { /* fail-open */ } },
  });
}
