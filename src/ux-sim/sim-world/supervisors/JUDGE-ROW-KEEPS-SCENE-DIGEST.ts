import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-ROW-KEEPS-SCENE-DIGEST', title: 'The judge keeps a digest of its scene list',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'scene-digest'); mkdirSync(root, { recursive: true });
    const file = join(root, 'cache.json'), head = 'a'.repeat(40), count = 150;
    const index = new Map(Array.from({ length: 3000 }, (_, i) => [`SCENE-${i}`, 'supervisors']));
    const open = () => signingCache(root, () => 'land', () => {}, { file, epoch: () => 'rules', scenes: () => index, inactiveRefreshTicks: 100, ruling: () => '' });
    const receipt = { head, dir: 'PREGATE-GREEN/scene', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 };
    const deps: CollectorDeps = { merged: new Map(Array.from({ length: count }, (_, i) => [i + 1, head])), landedHead: () => head,
      prMeta: () => null, receipt: () => receipt, security: () => [] };
    const seed = open(); seed.beginPass();
    for (let pr = 1; pr <= count; pr++) seed.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head,
      files: ['src/x.ts'], diffNames: [pr === 1 ? 'SCENE-1' : 'OTHER'], securityFindings: [], receipt, binding: null } as PrFacts, true);
    seed.flush(true);
    const rowDir = `${file}.d`, listDir = `${file}.scenes`;
    const rows = readdirSync(rowDir), list = readdirSync(listDir);
    if (rows.length !== count || list.length !== 1) return { ok: false, diff: 'rows did not share a single list' };
    const first = JSON.parse(readFileSync(join(rowDir, '1.json'), 'utf8'));
    const originalList = JSON.parse(readFileSync(join(listDir, list[0]!), 'utf8'));
    // Compare equal logical rows in old and new form using the same shipped cache entry.
    for (const name of rows) {
      const path = join(rowDir, name), row = JSON.parse(readFileSync(path, 'utf8'));
      delete row.scenesDigest; row.scenes = originalList; writeFileSync(path, JSON.stringify(row));
    }
    const before = open(), startBefore = performance.now();
    for (let pr = 1; pr <= count; pr++) before.tier(pr, deps, true);
    const beforeSec = (performance.now() - startBefore) / 1000, beforeStats = before.walkStats();
    // Migration uses a bounded budget and retains the original scene list.
    before.flush(true);
    const after = open(), startAfter = performance.now();
    for (let pr = 1; pr <= count; pr++) after.tier(pr, deps, true);
    const afterSec = (performance.now() - startAfter) / 1000, stats = after.walkStats();
    if (stats.listFilesRead !== 1 || stats.bytesParsed >= beforeStats.bytesParsed / 4)
      return { ok: false, diff: `cache walk did not share the list: ${JSON.stringify(stats)}` };
    index.set('SCENE-1', 'judge');
    const changed = open();
    const active = Array.from({ length: count }, (_, i) => i + 1).filter(pr => changed.tier(pr, deps, true) === 'active');
    if (JSON.stringify(active) !== '[1]') return { ok: false, diff: `changed scene sent back ${JSON.stringify(active)}` };
    rmSync(join(listDir, `${first.scenesDigest}.json`));
    const missing = open();
    if (missing.tier(2, deps, true) !== 'active') return { ok: false, diff: 'missing list accepted' };
    // A writer is killed in the middle of a save (the judge is cut by its wall clock often): its lock stays, with its pid. The next round takes the lock
    // over at once and finishes its save; while a writer that is alive holds the lock, a save is left to the next one and counted.
    const lockRoot = join(ctx.universeRoot, 'scene-digest-lock'); mkdirSync(lockRoot, { recursive: true });
    const lockFile = join(lockRoot, 'cache.json'), saveLock = `${lockFile}.save.lock`;
    const openLocked = () => signingCache(lockRoot, () => 'land', () => {}, { file: lockFile, epoch: () => 'rules', scenes: () => index, inactiveRefreshTicks: 100, ruling: () => '' });
    const fill = (c: ReturnType<typeof openLocked>, pr: number) => { c.beginPass(); c.begin(pr)({ pr, merged: true, landedHead: head, ledgerHead: head, files: ['src/x.ts'], diffNames: ['OTHER'], securityFindings: [], receipt, binding: null } as PrFacts, true); };
    // Two writers at once: one holds the lock for a moment and lets it go; the save at the end of a round waits for it instead of leaving, and the rows of
    // both are there afterwards.
    const firstWriter = openLocked(); fill(firstWriter, 7); firstWriter.flush(true);
    const brief = spawn('sh', ['-c', `sleep 1; rm -f '${saveLock}'`], { stdio: 'ignore' });
    if (brief.pid === undefined) return { ok: false, diff: 'the made-up second writer did not start' };
    writeFileSync(saveLock, `${brief.pid}\n`);
    const second = openLocked(); fill(second, 8); second.flush(true);
    if (!existsSync(join(`${lockFile}.d`, '7.json')) || !existsSync(join(`${lockFile}.d`, '8.json')) || second.walkStats().savesSkipped !== 0)
      return { ok: false, diff: `expected the last save of a round to wait for a live writer and both writers' rows to stand, observed row 7 ${existsSync(join(`${lockFile}.d`, '7.json'))}, row 8 ${existsSync(join(`${lockFile}.d`, '8.json'))}, skipped ${second.walkStats().savesSkipped}` };
    await new Promise<void>(done => brief.once('exit', () => done()));
    const holder = spawn('sleep', ['600'], { stdio: 'ignore' });
    if (holder.pid === undefined) return { ok: false, diff: 'the made-up writer did not start' };
    writeFileSync(saveLock, `${holder.pid}\n`);
    // A save in the middle of a round (not the last one): it does not wait for a writer that is alive.
    let later = Date.now(); const waits = signingCache(lockRoot, () => 'land', () => {}, { file: lockFile, epoch: () => 'rules', scenes: () => index, inactiveRefreshTicks: 100, ruling: () => '', now: () => later });
    fill(waits, 1); later += 60_000; waits.flush(false);
    if (existsSync(join(`${lockFile}.d`, '1.json')) || waits.walkStats().savesSkipped !== 1) return { ok: false, diff: `expected a save left to the next one while a live writer holds the lock, observed row written ${existsSync(join(`${lockFile}.d`, '1.json'))}, skipped ${waits.walkStats().savesSkipped}` };
    const gone = new Promise<void>(done => holder.once('exit', () => done())); holder.kill('SIGKILL'); await gone;
    const next = openLocked(); fill(next, 2); next.flush(true);
    if (!existsSync(join(`${lockFile}.d`, '2.json')) || existsSync(saveLock)) return { ok: false, diff: `expected the next round to take the dead writer's lock over and finish its save, observed row written ${existsSync(join(`${lockFile}.d`, '2.json'))}, lock still there ${existsSync(saveLock)}` };
    ctx.recorder.event('judge.scene-digest', { before: { bytes: beforeStats.bytesParsed, seconds: beforeSec }, after: { bytes: stats.bytesParsed, seconds: afterSec, listFilesRead: stats.listFilesRead }, changed: active.length });
    return { ok: true };
  },
}];
