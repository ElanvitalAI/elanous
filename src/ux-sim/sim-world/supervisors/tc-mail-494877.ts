import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openMsgStore } from '../../../msg/msg-store.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const hand = 'src/ux-sim/sim-world/guardian/spot-covers-most.sim.test.ts';
const head = 'af6222b38e9a22d2553bc7483f3817a13731f000';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494877', title: 'Spot coverage scene and E4 retry',
  async run(ctx) {
    if (!existsSync(join(repo, hand))) return { ok: false, reason: 'hand test missing', diff: hand };
    const test = Bun.spawnSync([process.execPath, 'test', hand], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) return { ok: false, reason: 'hand test failed', diff: new TextDecoder().decode(test.stderr) };
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'SPOT-COVERS-MOST', title: 'Spot coverage proof', owner: 'TC-1', doneCriterion: `Proof: bun test ${hand}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'SPOT-COVERS-MOST');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('SPOT-COVERS-MOST') !== 'TC-1' || evidenceCommandOf(row) !== 'bun test src/ux-sim/sim-world/guardian/spot-covers-most.sim.test.ts')
        return { ok: false, reason: 'isolated hand registration not discoverable', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, source);
    }
    const root = join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`);
    mkdirSync(join(root, 'src/ux-sim/sim-world/guardian'), { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const row = { cell: 'SPOT-COVERS-MOST', head, path: hand };
      requestScene(mail, 'JUD', row);
      requestScene(mail, 'JUD', row);
      const messages = mail.list('TC');
      const expected = '[scene-missing] SPOT-COVERS-MOST@af6222b38e9a22d2553bc7483f3817a13731f000 — supply and register src/ux-sim/sim-world/guardian/spot-covers-most.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }
    const result = await exercise(root, ctx.seed, { cell: 'SPOT-COVERS-MOST', head, path: hand });
    ctx.recorder.event('spot.e4', result);
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 || first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) {
      return { ok: false, reason: 'E4 did not resume correctly', diff: JSON.stringify(result) };
    }
    return { ok: true };
  },
}];
