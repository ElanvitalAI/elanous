// HQ-VIEW-NOT-HERE — an empty mailbox or decision list on a worker is not «nothing there»: the ledgers live at HQ.
//
// S: 12-22 a cloud worker answered `msg list` «No messages», `decisions list` «0» (rc 0). 52 of its 379 mission records asked for one.
// A: only an empty answer is questioned, and only on proof that HQ is elsewhere: the lease names another holder, or HQ leased this
//    host a credential. A machine that serves itself keeps its empty list. The refusal is the write door's (rc 4), said to machines too.
// 세 얼굴: 관측 = `hq.fence read-not-here` / 판단 근거 = lease holder ⊕ leased credential / 수복과 인계 = the line says to go on without it.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { hqFenceDecision, type HqDeps } from './hq.js';
import { isIsolatedLedgerWriteRoot } from './ledger-write-target.js';

const NOT_HERE_EXIT = 4; // not-policy: the exit code a refused ledger write already has
export interface LedgerNotHere { readonly visible: false; readonly code: 'hq-ledger-not-here'; readonly ledger: string; readonly hq: string | null; readonly say: string; readonly exit: number }
export interface LedgerViewDeps { readonly root?: string; readonly hq?: HqDeps; readonly isolated?: boolean }

/** null = this host's ledger is the one to read (HQ itself, a machine of its own, a test universe). Never throws. */
export function ledgerNotHere(ledger: string, deps: LedgerViewDeps = {}): LedgerNotHere | null {
  try {
    const root = deps.root ?? elanousStateRoot();
    if (deps.isolated ?? isIsolatedLedgerWriteRoot(root)) return null;
    let leased = false;
    try { leased = readdirSync(join(root, 'secrets-lease', 'meta')).some(f => f.endsWith('.json')); } catch { /* HQ leased nothing here */ }
    const d = hqFenceDecision('ledger-cli', deps.hq);
    if (d.run || d.reason !== 'not-holder' || !(d.holder || leased)) return null;
    try { debug.log('hq.fence', 'read-not-here', { ledger, holder: d.holder }); } catch { /* observation is fail-soft */ }
    return { visible: false, code: 'hq-ledger-not-here', ledger, hq: d.holder ?? null, exit: NOT_HERE_EXIT,
      say: `${ledger}: not visible from this host. This is not an empty list: the ledger is at HQ${d.holder ? ` (${d.holder})` : ''}. Go on with what the goal text says; do not try again here.` };
  } catch { return null; }
}
