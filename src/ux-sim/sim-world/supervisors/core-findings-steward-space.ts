import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../../../release-loop/checklist.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { workNext } from '../../../steward/space/work-next.js';
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { createVoiceTranscriptHandler } from '../../../voice/addressee.js';
import type { SimWorldScenario } from '../types.js';

// Run the board walk in its own process so config and SQLite are isolated from the kernel.
export function boardCase(root: string): void {
  setElanousConfigDir(root);
  addItem('9.9.8', { id: 'P-1', title: 'fixture', owner: 'TC-1', doneCriterion: 'bun test x.test.ts passes' });
  addItem('9.9.9', { id: 'REAL', title: 'real candidate', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
  const result = workNextAcrossBoards('TC-1', {
    versions: ['9.9.8', '9.9.9'],
    depsFor: version => ({ version, now: () => Date.parse('2026-11-25T08:00:00Z'),
      scopeOf: () => 'TC', lastActiveMs: () => undefined,
      cells: () => listChecklist(version).items,
      swap: (id, input) => swapOwnerIf(version, id, input), record: () => {},
    }),
  });
  if (result.code !== 0 || result.version !== '9.9.9' || result.cell.id !== 'REAL'
    || result.tried.join(',') !== '9.9.8,9.9.9'
    || listChecklist('9.9.8').items[0]?.owner !== 'TC-1'
    || listChecklist('9.9.9').items[0]?.owner !== 'TC-1') throw new Error(JSON.stringify(result));
  // The atomic guard itself also excludes markers when no walk-provided exclusions exist.
  addItem('9.9.6', { id: 'OTHER', title: 'fixture', owner: 'TC-2', doneCriterion: 'x.test.ts' });
  addItem('9.9.7', { id: 'NEXT', title: 'real', priority: 'P1', doneCriterion: 'bun test src/real.test.ts passes' });
  const guarded = workNext('TC-2', { version: '9.9.7', walkedVersions: ['9.9.6', '9.9.7'],
    now: () => Date.parse('2026-11-25T08:00:00Z'), scopeOf: () => 'TC', lastActiveMs: () => undefined,
    cells: () => listChecklist('9.9.7').items, swap: (id, input) => swapOwnerIf('9.9.7', id, input), record: () => {},
  });
  if (guarded.code !== 0 || guarded.cell.id !== 'NEXT' || listChecklist('9.9.6').items[0]?.owner !== 'TC-2'
    || listChecklist('9.9.7').items[0]?.owner !== 'TC-2') throw new Error(JSON.stringify(guarded));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-STEWARD-SPACE',
  title: 'Board walk, rebuild reconciliation and voice controls',
  async run(ctx) {
    const boardRoot = join(ctx.universeRoot, 'board');
    const script = `import { boardCase } from ${JSON.stringify(import.meta.path)}; boardCase(${JSON.stringify(boardRoot)})`;
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, HOME: boardRoot, ELANOUS_STATE_DIR: boardRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(boardRoot), ELANOUS_SIMKIT_RUN_ID: ctx.scenarioId } as unknown as NodeJS.ProcessEnv });
    if (child.status !== 0) return { ok: false, diff: `board walk failed: ${child.error ?? child.stderr}` };
    ctx.recorder.event('board.walk', { status: child.status });
    const root = join(ctx.universeRoot, 'rebuild');
    const reviews = join(root, 'reviews'); mkdirSync(reviews, { recursive: true });
    const target = { repo: 'fixture/rebuild', cwd: root }, policy = { base: 'main', seat: 'OP' };
    const options = { onBase: (paths: readonly string[]) => paths };
    const oldHead = 'a'.repeat(40), head = 'b'.repeat(40);
    const longFinding = 'The original finding requires a complete repair of the boundary, including the exact details after 120 characters: retain this distinctive final sentence without losing any data.';
    const queue = (h: string) => queueReviewedPrRebuild(reviews, { number: 7, head: h, files: ['src/target.ts'] }, target, policy, root, options);
    await queue(oldHead);
    await queue(head); // Existing row at this head still has no findings.
    const headRows = listHarnessQueue({ root });
    if (headRows.length !== 1 || !headRows[0]?.input.includes(head) || headRows[0]?.input.includes(oldHead))
      return { ok: false, diff: 'rebuild queue retained the old head' };
    writeFileSync(join(reviews, `pr-7-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary,
      securityFindings: [], mustFix: [longFinding],
    }));
    const current = await queue(head);
    const again = await queue(head);
    const rows = listHarnessQueue({ root });
    if (rows.length !== 1 || rows[0]?.id !== current.id || !rows[0]?.input.includes(head)
      || !rows[0]?.input.includes(longFinding) || rows[0]?.input.includes(oldHead)
      || !rows[0]?.launchArgs?.[2] || !readFileSync(rows[0].launchArgs[2], 'utf8').includes(rows[0].input) || again.id !== current.id || !again.existing) {
      return { ok: false, diff: 'rebuild queue did not reconcile head and full legacy finding' };
    }
    for (const text of ['Elanous, stop talking and open the browser', '엘라누스, 멈춰 그리고 브라우저 열어', '엘라누스, 멈추고 브라우저 열어']) {
      let speaking = true;
      const submitted: string[] = [];
      const handler = createVoiceTranscriptHandler({ submit: x => submitted.push(x), notify: () => {}, bargeIn: {
        speaking: () => speaking, interrupt: () => { speaking = false; }, observe: () => {},
      } });
      handler({ kind: 'final', text });
      ctx.recorder.event('voice.mixed', { text, speaking, submitted });
      if (!speaking || submitted.length !== 0) return { ok: false, diff: `mixed speech interrupted or submitted: ${text}` };
    }
    for (const text of ['Elanous, continue', '엘라누스, 멈춰']) {
      const submitted: string[] = [];
      const handler = createVoiceTranscriptHandler({ submit: x => submitted.push(x), notify: () => {}, bargeIn: {
        speaking: () => false, interrupt: () => { throw new Error('idle interrupt'); }, observe: () => {},
      } });
      handler({ kind: 'final', text });
      if (submitted.length !== 0) return { ok: false, diff: `late speech control submitted: ${text}` };
    }
    return { ok: true };
  },
}];
