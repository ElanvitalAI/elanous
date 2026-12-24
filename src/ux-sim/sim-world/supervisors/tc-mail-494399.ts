import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { requestScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { workingBoardHandCellLookups } from '../../../kit/mail-route/hand-cells.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { addItem, evidenceCommandOf, listChecklist } from '../../../release-loop/checklist.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const path = 'src/graph-v2/author/m1-e2e.sim.test.ts';
const head = 'e4b4935458ec5137fbd09a2a88f0a7c7de72f4b2';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-494399', title: 'Canvas M1 scene and E4 recovery',
  async run(ctx) {
    if (!existsSync(join(repo, path))) return { ok: false, reason: 'requested scene missing', diff: path };
    const child = Bun.spawn([process.execPath, 'test', path], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
    const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (exit !== 0 || !stderr.includes('1 pass') || !stderr.includes('0 fail')) return { ok: false, reason: 'requested scene failed', diff: `${stdout}\n${stderr}` };
    const root = join(ctx.universeRoot, `mail-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const mail = openMsgStore(join(root, 'mail.sqlite'));
    try {
      const row = { cell: 'CANVAS-M1-E2E-SCENE', head, path };
      requestScene(mail, 'JUD', row);
      requestScene(mail, 'JUD', row);
      const messages = mail.list('TC');
      const expected = '[scene-missing] CANVAS-M1-E2E-SCENE@e4b4935458ec5137fbd09a2a88f0a7c7de72f4b2 — supply and register src/graph-v2/author/m1-e2e.sim.test.ts as a hand cell. E4 resumes when the scene appears or the head changes.';
      if (messages.length !== 1 || messages[0]?.body !== expected) return { ok: false, reason: 'synthetic mail mismatch', diff: JSON.stringify(messages) };
    } finally { mail.close(); }
    const previous = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(join(ctx.universeRoot, `board-${ctx.seed}-${ctx.engine}`), 'programmatic');
      addItem('0.4.27', { id: 'CANVAS-M1-E2E-SCENE', title: `Canvas M1 proof ${path}`, owner: 'TC-1', doneCriterion: `Proof: bun test ${path}` });
      const row = listChecklist('0.4.27').items.find(item => item.id === 'CANVAS-M1-E2E-SCENE');
      const lookup = workingBoardHandCellLookups({ readVersion: () => '0.4.27', list: version => listChecklist(version).items });
      if (!row || lookup.cellOwnerOf('CANVAS-M1-E2E-SCENE') !== 'TC-1' || evidenceCommandOf(row) !== 'bun test src/graph-v2/author/m1-e2e.sim.test.ts') return { ok: false, reason: 'synthetic hand cell lookup failed', diff: JSON.stringify(row) };
    } finally {
      resetElanousConfigDir();
      if (previous) setElanousConfigDir(previous, previousSource);
    }
    const e4root = join(ctx.universeRoot, `e4-${ctx.seed}-${ctx.engine}`);
    mkdirSync(join(e4root, 'src/graph-v2/author'), { recursive: true });
    const result = await exercise(e4root, ctx.seed, { cell: 'CANVAS-M1-E2E-SCENE', head, path });
    const first = result.first;
    if (first.runs !== 1 || first.breakerOpen || first.supply !== 1 || first.receipts !== 1 || first.verdict !== 'scene-missing' || first.counted !== 0 || first.signs !== 0 || result.newHead !== 'scene-missing' || result.supplied !== 'door-failed' || result.supply !== 2) return { ok: false, reason: 'E4 did not resume', diff: JSON.stringify(result) };
    ctx.recorder.event('tc-mail-494399', { syntheticMail: 1, handTest: 'passed', newHead: result.newHead, supplied: result.supplied });
    return { ok: true };
  },
}];
