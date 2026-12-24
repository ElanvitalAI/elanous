import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sceneImportsTarget } from '../../../kit/principles-lint/core-edge-proof.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

const TARGET = 'apps/browser-extension/service-worker.js';
const MODULE = 'src/ux-sim/sim-world/supervisors/scene-read-files-count-as-touched.ts';
const FIXTURE = 'READ-FILES-FIXTURE';
// A comment mentions apps/browser-extension/service-worker.js: it is not an import.

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: FIXTURE, title: 'Runtime read fixture', async run(ctx) {
    const source = ctx.readProduct(TARGET);
    return source.length ? { ok: true } : { ok: false, diff: 'worker content expected nonempty, observed empty' };
  } },
  { id: 'READ-FILES-NO-READ', title: 'No read fixture', async run() { return { ok: true }; } },
  { id: 'SCENE-READ-FILES-COUNT-AS-TOUCHED', title: 'Runtime reads count as touched only when recorded', async run(ctx) {
    const product = ctx.readProduct(TARGET);
    if (!product.length) return { ok: false, diff: `shipped runtime worker expected nonempty content, observed empty` };
    const root = join(ctx.universeRoot, 'fixture');
    const pack = join(root, 'src/ux-sim/worlds');
    mkdirSync(join(pack, 'packs/supervisors'), { recursive: true });
    mkdirSync(join(root, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
    writeFileSync(join(root, MODULE), readFileSync(import.meta.path));
    writeFileSync(join(pack, 'packs/supervisors/read.yaml'), `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${FIXTURE}\n    module: ${MODULE}\n  - id: READ-FILES-NO-READ\n    module: ${MODULE}\n`);
    const expectFile = join(pack, 'sim-world-expect.json');
    const rows = {
      [`supervisors/${FIXTURE}`]: { expect: 'green', greenSince: '2026-12-23', reason: 'runtime fixture' },
      'supervisors/READ-FILES-NO-READ': { expect: 'green', greenSince: '2026-12-23', reason: 'no read fixture' },
    };
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: rows }));
    const proof = { kind: 'sim', ref: `supervisors/${FIXTURE}`, status: 'exists' } as const;
    const failure = (label: string, expected: unknown, observed: unknown) => ({ ok: false as const, diff: `${label} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}` });
    const before = sceneImportsTarget(proof, [TARGET], root);
    if (before !== false) return failure('comment-only target', false, before);
    const run = (only: string, label: string) => runSimWorldPackInProcess({ world: 'supervisors', seed: ctx.seed, engine: 'legacy', only, runDir: join(root, label), packRoot: pack, expectFile, expectBaseFile: null });
    const measured = await run(FIXTURE, 'read');
    const verdict = measured.rows[0]?.verdict;
    if (verdict !== 'pass') return failure('real runtime read verdict', 'pass', verdict);
    const entries = JSON.parse(readFileSync(expectFile, 'utf8')).entries;
    const names = entries[`supervisors/${FIXTURE}`].productFiles;
    if (JSON.stringify(names) !== JSON.stringify([TARGET])) return failure('automatically pinned files', [TARGET], names);
    const events = readFileSync(join(measured.rows[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const event = events.find((x: { kind: string }) => x.kind === 'product.read');
    const hash = createHash('sha256').update(readFileSync(join(import.meta.dir, '../../../../', TARGET))).digest('hex');
    if (event?.data?.path !== TARGET || event?.data?.sha256 !== hash) return failure('real entry product.read event', { path: TARGET, sha256: hash }, event?.data);
    const after = sceneImportsTarget(proof, [TARGET], root);
    if (after !== true) return failure('runtime-read target at real door', true, after);
    entries['supervisors/READ-FILES-NO-READ'].productFiles = [TARGET];
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries }));
    const forged = await run('READ-FILES-NO-READ', 'forged');
    const forgedVerdict = forged.rows[0]?.verdict;
    if (forgedVerdict !== 'contract-violation') return failure('hand-typed unread target verdict', 'contract-violation', forgedVerdict);
    if (!forged.rows[0]?.diffFirstLine?.includes(`expected [\"${TARGET}\"], observed []`)) return failure('hand-typed unread target diagnostic', `expected [\"${TARGET}\"], observed []`, forged.rows[0]?.diffFirstLine);
    let forbidden = 'accepted';
    try { ctx.readProduct('src/ux-sim/sim-world/types.ts'); } catch { forbidden = 'refused'; }
    if (forbidden !== 'refused') return failure('sim source read', 'refused', forbidden);
    ctx.recorder.event('scene.read-files.proof', { before, after, verdict, forgedVerdict, forbidden });
    return { ok: true };
  } },
];
