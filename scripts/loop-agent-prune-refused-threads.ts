#!/usr/bin/env bun
// cell: DSP-VOICE-REFUSAL-LOOP (0.4.5 P0) · expires: 2026-12-31 (one-time cleanup — the runtime no longer writes unmarked refusals
// and thread() never replays them; delete this script after the 0.4.5 rail has run it on every host).
// Drops the voice-refusal turns from <loop-agents home>/<agent>/threads/*.jsonl (backup threads.bak-<stamp> first · idempotent).
// Usage: bun scripts/loop-agent-prune-refused-threads.ts --home ~/.elanous/loop-agents [--agent dsp] [--dry-run]
//   --home is required (no default: the operating universe and the tree's test universe have different state roots).
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pruneRefusedThreadTurns } from '../src/loop-agent/voice-refusal.js';

const argv = process.argv.slice(2);
const val = (k: string): string | null => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] ?? null : null; };
const home = val('--home');
if (!home || !existsSync(home)) { console.error('usage: --home <loop-agents dir> [--agent <id>] [--dry-run]'); process.exit(2); }
const agent = val('--agent');
const dryRun = argv.includes('--dry-run');
const agents = agent ? [agent] : readdirSync(home).filter(d => existsSync(join(home, d, 'threads')));
let total = 0;
for (const a of agents) {
  const r = pruneRefusedThreadTurns(join(home, a), { dryRun });
  total += r.removed;
  if (r.removed || agent) console.log(`${a}\tfiles ${r.files}\tchanged ${r.changed}\tremoved ${r.removed}${r.backup ? `\tbackup ${r.backup}` : ''}${dryRun ? '\t(dry-run)' : ''}`);
}
console.log(`total removed ${total}${dryRun ? ' (dry-run)' : ''}`);
