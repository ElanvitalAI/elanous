// Scene driver of the inner watchdog sidecar (src/kit/homeostasis/scenes.ts S1 · S2 · E1) — the REAL inner loop (innerPorts ⊕
// runInner) in its own process, bound to a test universe. Only two ports differ from live: the tick door writes the agent's tick
// fact (a scene has no eln tick to run) and the record port appends to <universe>/inner-actions.jsonl.
//   bun scene-sidecar.ts <universe> <agent> <spec.json> <maxSamples> [hangAfter]
// hangAfter = after that many samples the process busy-loops forever (alive but stuck — E1).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { innerPorts } from './live.js';
import { runInner } from './inner.js';
import { loadAgentHomeostasis, parseHomeostasis, readKitPolicyRaw } from './spec.js';

const [universe, agent, specPath, maxS, hangAfter] = process.argv.slice(2);
const block = JSON.parse(readFileSync(specPath!, 'utf8')) as unknown;
const { spec, errors } = parseHomeostasis(agent!, agent!.toUpperCase(), block, readKitPolicyRaw(), { trigger: loadAgentHomeostasis(agent!).spec?.trigger ?? null });
if (!spec) { console.error(errors.join('\n')); process.exit(2); }
const home = join(universe!, 'loop-agents', agent!);
writeFileSync(join(universe!, 'homeostasis', 'inner', `${agent}.pid`), String(process.pid));
const base = innerPorts(spec, universe!);
let n = 0;
const ports = {
  ...base,
  door: (argv: readonly string[]) => { writeFileSync(join(home, 'last-pulse.json'), JSON.stringify({ at: new Date().toISOString(), by: `scene door ${argv.join(' ')}` })); return { ok: true, line: `scene tick ${argv.join(' ')}` }; },
  record: (action: string, why: string, line: string, at: string) => { appendFileSync(join(universe!, 'inner-actions.jsonl'), `${JSON.stringify({ action, why, line, at, pid: process.pid })}\n`); },
  heartbeat: (hb: Parameters<typeof base.heartbeat>[0]) => {
    base.heartbeat(hb); n++;
    if (hangAfter && n >= Number(hangAfter)) { const end = Date.now() + 10 * 60_000; while (Date.now() < end) { /* E1: alive but stuck */ } }
  },
};
await runInner(spec, ports, { maxSamples: Number(maxS) });
