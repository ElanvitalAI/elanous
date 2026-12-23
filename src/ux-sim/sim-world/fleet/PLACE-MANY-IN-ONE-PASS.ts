// PLACE-MANY-IN-ONE-PASS — 12-23: 33 seats free, 5 bodies running. One mission took four connections and up to 25 s of waiting for its receipt,
// and every host question read the 60 MB ledger again, so a pass of 90 s started one to three goals.
// Real: the live launch door, the shell scripts it sends, the shipped policy, the ledger read of the room question, the index of main.
// Given: `ssh` is a script that runs the command in this folder, or answers like a host that is away.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, loadFleetConductorPolicy, saveLedger, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { ledgerInflight } from '../../../kit/stage-slots/live.js';
import { mergedOnMain } from '../../../land-graph/landed-local.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PROMPT = `Fix the launch 'door'.\n${'긴 줄 "인용" $HOME `x`\n'.repeat(2_000)}CHILD_RESULT GOAL-1 pr=<n> head=<sha>\n`;
/** One launch through `ssh`. `body` = what the fake ssh does with the command ($cmd) */
function launch(root: string, name: string, body: string) {
  const at = join(root, name), hop = join(at, 'ssh'), log = join(at, 'calls'), work = join(at, 'work');
  mkdirSync(at, { recursive: true });
  // the body's own start (checkout, mission) is left out: a host needs a repository for it
  writeFileSync(hop, `#!/bin/bash\necho call >> ${shellQuote(log)}\nfor cmd; do :; done\n${body}\n`); chmodSync(hop, 0o755);
  const base = loadFleetConductorPolicy();
  const { ports } = liveDeps({ input: { vars: { seatState: at, stateRoot: at } } } as never, { hostHoldReason: () => null,
    policy: { ...base, placement: { ...base.placement, sshArgv: [hop], scpArgv: [hop], remoteWork: work } } });
  const from = Date.now(), r = ports.launchMission!('worker-a', 'batch-1', PROMPT, { agent: 'codex' }, null), file = join(work, 'batch-1', 'prompt.txt');
  return { r, sec: (Date.now() - from) / 1000, calls: readFileSync(log, 'utf8').trim().split('\n').length, whole: existsSync(file) && readFileSync(file, 'utf8') === PROMPT,
    started: existsSync(join(work, 'batch-1', 'starting')), waitSec: base.missionDoor.launchWaitSec };
}
const CASES: Record<string, { title: string; run(root: string): unknown }> = {
  'ONE-CONNECTION': { title: 'A mission starts in one connection with its whole prompt, and the pass does not wait for a slow start', run: root => {
    const x = launch(root, 'one', 'mkdir -p "$HOME"; exec sh -c "$cmd"');
    return (x.r.ok && x.calls === 1 && x.whole && x.started && x.sec < x.waitSec + 5) || x; } },
  'CUT-PROMPT': { title: 'A prompt that arrives cut starts nothing, and the goal is refused there', run: root => {
    const x = launch(root, 'cut', 'head -c 900 | sh -c "$cmd"');
    return (!x.r.ok && x.r.detail === 'mission prompt upload failed' && !x.started && !x.whole) || x; } },
  'HOST-AWAY': { title: 'A host that never answered started nothing: the goal goes to the next host now', run: root => {
    const x = launch(root, 'away', 'echo "ssh: connect to host worker-a port 22: Operation timed out" >&2; exit 255');
    return (!x.r.ok && !x.started && x.calls === 1) || x; } },
  'LINE-LOST': { title: 'A line lost after the start may have started the mission: the goal is kept there and read by the next pass', run: root => {
    const x = launch(root, 'lost', 'sh -c "$cmd"; echo "client_loop: send disconnect: Broken pipe" >&2; exit 255');
    return (x.r.ok && x.r.pending === true && x.started) || x; } },
  'LEDGER-READ-ONCE': { title: 'The room question follows the ledger: the same file is read once, a new one at once', run: root => {
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const write = (n: number) => saveLedger({ dir } as never, { goals: {}, batches: Object.fromEntries(Array.from({ length: n }, (_, i) => [`b${i}`, { id: `b${i}`, host: 'worker-a', goals: ['g'], state: 'placed', at: '2026-12-23T06:00:00Z' }])), pregates: {} } as unknown as Ledger);
    const count = () => { const x = ledgerInflight(root).get('worker-a') ?? []; return typeof x === 'number' ? x : x.length; };
    write(2); const first = ledgerInflight(root), same = ledgerInflight(root) === first, two = count(); write(3);
    return (same && two === 2 && count() === 3) || { same, two, now: count() }; } },
  'MAIN-READ-ONCE': { title: 'A hundred questions about landed PRs read the tip of main once, and a later pass reads it again', run: root => {
    let reads = 0, tip = 'a'.repeat(40);
    const git = (args: string[]) => { if (args[0] === 'rev-parse') { reads++; return { status: 0, stdout: `${tip}\n` }; } return { status: args[0] === 'log' ? 0 : 1, stdout: `${tip}\t2026-12-23T06:00:00Z\tone (#7)\n` }; };
    const held = mergedOnMain(join(root, 'held'), git, 60_000); for (let i = 0; i < 100; i++) held(7);
    const once = reads, landed = held(7) && !held(8); tip = 'b'.repeat(40); mergedOnMain(join(root, 'held'), git, 60_000)(7);
    return (once === 1 && landed && reads === 2) || { once, landed, reads }; } },
};
export const CASE_NAMES = Object.keys(CASES);
export const redOf = (name: string, root: string): string | null => { const r = CASES[name]!.run(root); return r === true ? null : JSON.stringify(r); };
export const simWorldScenarios: readonly SimWorldScenario[] = CASE_NAMES.map(name => ({ id: `PLACE-MANY-${name}`, title: CASES[name]!.title, async run(ctx) {
  const red = redOf(name, join(ctx.universeRoot, name)); ctx.recorder.event('place-many', { ok: !red }); return red ? simWorldFailure('the launch differs', red) : { ok: true }; } }));
