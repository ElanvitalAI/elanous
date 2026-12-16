// HOST-RECOVERED-TRIGGER — the live steps of graphs/triggers/host-liveness-recovered.yaml (the node file
// graphs/loop-agents/guardian/nodes/host-recovered.ts only dispatches here).
//   react  = every unconsumed host.recovered event → start the host's waiting experiments (run tag only) ⊕ one control line
//   verify = last.json written this run · no failed launch · every line posted
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { loadRecoveredPolicy, reactRecovered, verifyRecovered, type ReactDeps, type RecoveredEventRow } from './recovered.js';

const parseRows = (text: string): RecoveredEventRow[] => {
  const out: RecoveredEventRow[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as RecoveredEventRow; if (r && typeof r.id === 'string' && typeof r.topic === 'string') out.push(r); } catch { /* a torn line is no event */ }
  }
  return out;
};

export function readTriggerEvents(path: string): RecoveredEventRow[] {
  return existsSync(path) ? parseRows(readFileSync(path, 'utf8')) : [];
}

/** The rows after byte `offset` up to the last whole line (a half-written tail line waits for the next run) · a different file
 *  (ledgerId = dev:ino ≠ the cursor's) or one shorter than the offset was replaced / rotated → read from 0. */
export function readTriggerEventsFrom(path: string, offset: number, ledgerId?: string): { rows: RecoveredEventRow[]; end: number; ledgerId?: string } {
  if (!existsSync(path)) return { rows: [], end: 0 };
  const st = statSync(path); const size = st.size; const id = `${st.dev}:${st.ino}`;
  const from = offset > size || (ledgerId !== undefined && ledgerId !== id) ? 0 : offset;
  if (size === from) return { rows: [], end: from, ledgerId: id };
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) return { rows: [], end: from, ledgerId: id };
    return { rows: parseRows(buf.subarray(0, lastNl + 1).toString('utf8')), end: from + lastNl + 1, ledgerId: id };
  } finally { closeSync(fd); }
}

/** The live dependencies: trigger ledger · world ledger · registry tags · detached `eln` child · `eln msg post`. */
export function liveReactDeps(stateRoot: string, now = new Date(), opts: { ledgerPath?: string } = {}): ReactDeps {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const te = require('../../loops/trigger-events.js') as typeof import('../../loops/trigger-events.js');
  const rl = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  const wr = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
  const hr = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
  const sp = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const policy = loadRecoveredPolicy();
  let ledger: ReturnType<typeof rl.readResourceLedger> | null = null;
  const events = () => (ledger ??= rl.readResourceLedger(opts.ledgerPath ?? rl.resourceLedgerPath()));
  return {
    now, stateRoot, policy,
    triggerEvents: c => readTriggerEventsFrom(te.triggerEventLedgerPath(stateRoot), c.offset, c.ledgerId),
    ledgerEvents: events,
    tagsOf: host => { const row = hr.hostRowOf(wr.foldWorld(events(), now).actors, host); return row?.registered ? row.tags : null; },
    record: rows => { rl.recordWorldEvents(rows as never, opts.ledgerPath ?? rl.resourceLedgerPath()); ledger = null; },
    launch: (args, log) => {
      let fd: number | null = null;
      try {
        fd = openSync(log, 'a');
        const child = sp.spawnElanous(args, { stateDir: stateRoot, detached: true, stdio: ['ignore', fd, fd] });
        const pid = child.pid;
        child.unref();
        return typeof pid === 'number' ? { ok: true, pid } : { ok: false, error: 'spawn returned no pid' };
      } catch (e) { return { ok: false, error: String((e as Error).message).slice(0, 300) }; }
      finally { if (fd !== null) closeSync(fd); }
    },
    notify: line => {
      const n = policy.notify;
      const r = sp.spawnElanousSync(['msg', 'post', '--from', n.from, '--to', n.to, '--kind', n.kind, '--intent', n.intent, '--body', line], { stateDir: stateRoot, encoding: 'utf8', timeout: 30_000 });
      return r.status === 0;
    },
  };
}

export function reactStep(stateRoot: string, deps: ReactDeps = liveReactDeps(stateRoot)): Record<string, unknown> {
  const r = reactRecovered(deps);
  const failed = r.reactions.filter(x => x.failed.length);
  return { outcome: failed.length || r.unposted ? 'fail' : 'ok', reacted: r.reactions.length, unposted: r.unposted, lines: r.reactions.map(x => x.line).slice(0, 10) };
}

export const verifyStep = verifyRecovered;
