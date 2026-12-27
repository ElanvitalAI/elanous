// Partial evidence: the canary file door can measure the last JSONL row, and refuses broken rows.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCanaryPack } from '../../../kit/canary/index.js';
import { readProbe, type CanaryDeps } from '../../../loop-agent/v3/canary-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-JSONL-CANARY-READER', title: 'Train ledger last-row age reader',
  async run(ctx) {
    const root = ctx.universeRoot;
    const file = join(root, 'land-graph', 'train.jsonl');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const pack = parseCanaryPack(`schema: 1\nbuild: { file: install.json }\nprobes:\n  - id: train-age\n    read: { file: '{stateRoot}/land-graph/train.jsonl', jsonl_last: true, json: { age_of: at } }\n    fail_if: { over: 15 }\nrollback: { cmd: [rollback], undo: [undo] }\nsuspects: { repo: test }\n`).pack;
    if (!pack) return simWorldFailure('probe policy refused', 'probe policy refused');
    const now = new Date('2026-12-25T00:30:00Z');
    const deps = { vars: { stateRoot: root }, readFile: (p: string) => {
      try { return { text: readFileSync(p, 'utf8'), mtimeMs: statSync(p).mtimeMs }; } catch { return null; }
    } } as CanaryDeps;
    if (readProbe(pack.probes[0]!, deps, now).value !== null) return simWorldFailure('missing row accepted', 'missing row must be unmeasured');
    writeFileSync(file, '{"at":"2026-12-25T00:00:00Z"}\n{"at":"2026-12-25T00:14:00Z"}\n');
    const age = readProbe(pack.probes[0]!, deps, now).value;
    if (age !== 16) return simWorldFailure(`last row age: ${age}`, 'last row age must be 16 minutes');
    writeFileSync(file, '{"at":"2026-12-25T00:14:00Z"}\n{broken\n');
    if (readProbe(pack.probes[0]!, deps, now).value !== null) return simWorldFailure('broken row accepted', 'broken row must be unmeasured');
    ctx.recorder.event('train-jsonl-reader', { age, broken: 'unmeasured' });
    return { ok: true };
  },
}];
