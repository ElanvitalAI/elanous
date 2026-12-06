// HOST-CHANGE-RECORD — the steps of graphs/triggers/host-change-react.yaml (the graph node file
// graphs/loop-agents/guardian/nodes/host-change.ts only dispatches here, so the steps are typed and tested inside src/).
//   react  = every pending change → cognition ⊕ registry write ⊕ meter row · report {stateRoot}/host-registry/react/last.json
//   verify = last.json written this run · no failed reaction · no change left without a cognition row
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pendingChanges, reactToHostChanges, type ReactDeps, type Reaction } from './host-change.js';

const dir = (root: string) => join(root, 'host-registry', 'react');

export function reactStep(root: string, deps: ReactDeps = {}): Record<string, unknown> {
  const reactions: Reaction[] = reactToHostChanges(deps);
  const at = (deps.now ?? new Date()).toISOString();
  mkdirSync(dir(root), { recursive: true });
  writeFileSync(join(dir(root), 'last.json'), `${JSON.stringify({ at, reactions })}\n`);
  const failed = reactions.filter(r => r.result === 'failed');
  return { outcome: failed.length ? 'fail' : 'ok', reacted: reactions.length, failed: failed.map(r => `${r.host}:${r.change}`) };
}

export function verifyStep(root: string, sinceMs: number, pending: () => number = () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const r = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  return pendingChanges(r.readResourceLedger()).length;
}): Record<string, unknown> {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as { at: string; reactions: Reaction[] };
    if (Date.parse(rep.at) < sinceMs) return { outcome: 'fail', why: `last.json is from ${rep.at}` };
    const failed = rep.reactions.filter(r => r.result === 'failed');
    if (failed.length) return { outcome: 'fail', why: `reaction not applied: ${failed.map(r => `${r.host} ${r.change} (${r.action})`).join(' · ').slice(0, 300)}` };
    const left = pending();
    return left ? { outcome: 'fail', why: `${left} change row(s) still without a cognition row` } : { outcome: 'ok', reacted: rep.reactions.length };
  } catch (e) { return { outcome: 'fail', why: `no report (${(e as Error).message.slice(0, 120)})` }; }
}
