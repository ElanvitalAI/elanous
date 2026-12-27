// Child process for the READY-HEAD E2 concurrency and interrupted-tick scene.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';

const [dir, id, mode] = process.argv.slice(2);
if (!dir || !id || !mode) throw new Error('missing synthetic process arguments');
const at = Date.parse('2026-12-23T00:00:00Z');
const target = { slug: 'sim/ready-head-rest-e2', root: null };
const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
const store = fileDeskStore(join(dir, 'desk'), () => at);
const rehome = rehomeDesk(store, kinds, 8, () => ({ stranded: false, why: 'no receipt' }), () => at);
const inventory = (caller?: string) => readLandTickSnapshot(dir, {} as never, target, { cachedOnly: true, caller, now: () => at }).prs;
let first = true;
const deps: LandDeps = {
  now: () => new Date(at), stateRoot: dir, mode: 'live', slots: 0, org: { path: join(dir, 'federation.yaml') },
  listPrs: async caller => {
    const prs = inventory(caller);
    if (first && mode === 'pause') {
      first = false;
      writeFileSync(join(dir, 'held'), String(process.pid));
      await Bun.sleep(2_147_483_647);
    }
    return prs;
  },
  prNow: async n => inventory().find(p => p.number === n) ?? null,
  receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
  land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
};
const result = await tickLand(deps);
writeFileSync(join(dir, `result-${id}.json`), JSON.stringify({ skipped: result.skipped ?? null, error: result.error ?? null }));
