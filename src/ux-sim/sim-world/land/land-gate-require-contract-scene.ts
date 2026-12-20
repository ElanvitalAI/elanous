// LAND-GATE-REQUIRE-CONTRACT-SCENE — the landing gate refuses a PR whose contract proof scene is missing.
// Drives the REAL land decision (decide) and the REAL pregate receipt reader (readPregateReceipt) against a receipt
// written in ctx.universeRoot. A head whose contract scene ran green lands; the 12-18 defect (a focused-green receipt
// whose contract scene is missing, red, or was never checked) does not. A receipt from before the check omits the
// field and is not that defect.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, type Facts, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const CELL = 'LAND-GATE-REQUIRE-CONTRACT-SCENE';
const SCENE = 'land/LAND-GATE-REQUIRE-CONTRACT-SCENE';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GATE-REQUIRE-CONTRACT-SCENE',
  title: 'The landing gate refuses a PR whose contract proof scene is missing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'receipts');
    const write = (name: string, body: Record<string, unknown>): string => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ head: HEAD, pr: 32, status: 'LIGHT_PASS_NOT_FULL_GATE', host: 'sim', focused: ['src/land-graph/land-graph.test.ts'], rawDir: dir, grade: 'L2', steps: [{ name: 'focused', exit: 0 }], ...body }));
      return dir;
    };
    const greenDir = write('green', { contractScenes: { status: 'green', plan: [`${CELL}·${SCENE}`] }, coreProof: 'pass' });
    const missingDir = write('missing', { status: 'RED', failure: `core-proof-absent: ${CELL}·${SCENE}`, steps: [{ name: 'core-proof', exit: 1 }] });
    const redSceneDir = write('red-scene', { status: 'RED', failure: 'contract-scenes_RED', contractScenes: { status: 'red', plan: [`${CELL}·${SCENE}`] }, coreProof: 'pass', steps: [{ name: 'contract-scenes', exit: 1 }] });
    const uncheckedDir = write('unchecked', { coreProof: 'pass', contractScenes: { status: 'running', plan: [] } });
    const legacyDir = write('legacy', {});

    const read = (dir: string, red = false): Receipt => {
      const receipt = readPregateReceipt(dir, { red, expectedPr: 32 });
      if (!receipt) throw new Error(`receipt unreadable: ${dir}`);
      return receipt;
    };
    const pr: PrInfo = { number: 32, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: `[OP] ${CELL}`, author: 'TC', files: ['src/land-graph/land-graph.ts'], body: `칸: ${CELL}` };
    const facts = (receipt: Receipt): Facts => ({ pr, receipt, olderReceiptHead: null, focused: { pass: 9, fail: 0 }, hold: null, security: [], landedBefore: false });
    const verdict = (receipt: Receipt) => {
      const d = decide(facts(receipt));
      return { action: d.action, cls: d.cls ?? null };
    };

    const proved = read(greenDir);
    const missing = read(missingDir, true);
    const redScene = read(redSceneDir, true);
    const unchecked = read(uncheckedDir);
    const legacy = read(legacyDir);
    const provedLand = verdict(proved);
    const missingRefuse = verdict(missing);
    const redSceneRefuse = verdict(redScene);
    const uncheckedRefuse = verdict(unchecked);
    const legacyLand = verdict(legacy);
    // The mutation of the fix: the same focused-green bytes with the contract-scene record removed decide as the old gate did.
    const mutated = decide(facts({ ...proved, contractScenes: undefined }));

    const ok = proved.contractScenes === 'green' && provedLand.action === 'land' && provedLand.cls === null
      && missing.contractScenes === 'red' && missingRefuse.action === 'refuse' && missingRefuse.cls === 'contract-scene-absent'
      && redScene.contractScenes === 'red' && redSceneRefuse.action === 'refuse' && redSceneRefuse.cls === 'contract-scene-absent'
      && unchecked.contractScenes === 'absent' && uncheckedRefuse.action === 'refuse' && uncheckedRefuse.cls === 'contract-scene-absent'
      && legacy.contractScenes === undefined && legacyLand.action === 'land'
      && mutated.action === 'land';
    ctx.recorder.event('land.contract-scene', {
      proved: proved.contractScenes, provedLand, missing: missing.contractScenes, missingRefuse, redScene: redSceneRefuse.cls,
      unchecked: unchecked.contractScenes, uncheckedRefuse, legacy: legacy.contractScenes ?? null, legacyLand, mutated: mutated.action,
    });
    ctx.recorder.event('simkit.metric', { tasks: 5, completed: ok ? 5 : 0, hints: 0, calls: 5, costUsd: 0, timeMs: 1 });
    return ok ? { ok: true } : { ok: false, diff: `gate did not hold (proved=${provedLand.action}/${proved.contractScenes} missing=${missingRefuse.cls}/${missing.contractScenes} redScene=${redSceneRefuse.cls}/${redScene.contractScenes} unchecked=${uncheckedRefuse.cls}/${unchecked.contractScenes} legacy=${legacyLand.action} mutated=${mutated.action})` };
  },
}];
