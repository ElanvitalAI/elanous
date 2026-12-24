// Synthetic detached worker used only by OVERLAP-OFF-THE-TICK.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
const [jobPath, root] = process.argv.slice(2);
const job = JSON.parse(readFileSync(jobPath!, 'utf8'));
await Bun.sleep(3000);
const result = join(root!, 'loop-agents/train-manager/overlap-result.json');
const map = { nodes: [{ id: 'pr:1', pr: 1 }, { id: 'pr:2', pr: 2 }], edges: [{ a: 'pr:1', b: 'pr:2', level: 'strong', next: 'serialize', order: [1, 2], conflict: ['src/shared.ts'], basis: 'synthetic conflict', files: ['src/shared.ts'], weight: 3 }], suspects: [], ended: [] };
writeFileSync(result + '.tmp', JSON.stringify({ id: job.id, fingerprint: job.fingerprint, at: Date.now(), map, version: null, unmeasured: [] }));
renameSync(result + '.tmp', result);
