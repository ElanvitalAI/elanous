import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-KIND-STATIC',
  title: 'Refuse a static folder containing a key-like file',
  async run(ctx) {
    const root = join(ctx.universeRoot, `static-${ctx.seed}`);
    const folder = join(root, 'report');
    mkdirSync(join(folder, 'private'), { recursive: true });
    writeFileSync(join(folder, 'index.html'), '<a href="one.html">one</a><a href="two.html">two</a>');
    writeFileSync(join(folder, 'one.html'), '<p>one</p>');
    writeFileSync(join(folder, 'two.html'), '<p>two</p>');
    writeFileSync(join(folder, 'private', 'signing.key'), 'fixture');
    const child = spawnElanousBun(['app', 'add', './report'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    child.stdin.end();
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code === 0 || !err.includes('private/signing.key')) return simWorldFailure('expected nonzero exit and private/signing.key in the refusal', `observed exit ${code}, stdout ${JSON.stringify(out)}, stderr ${JSON.stringify(err)}`);
    ctx.recorder.event('key-refused', { filename: 'private/signing.key' });
    const noIndex = join(root, 'no-index');
    mkdirSync(noIndex);
    writeFileSync(join(noIndex, 'one.html'), '<p>one</p>');
    const missing = spawnElanousBun(['app', 'add', './no-index'], { cwd: root, stateDir: root, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    missing.stdin.end();
    const [missingOut, missingErr, missingCode] = await Promise.all([new Response(missing.stdout).text(), new Response(missing.stderr).text(), missing.exited]);
    if (missingCode === 0 || !missingErr.includes('Missing index.html') || !missingErr.includes('one page that lists the files')) return simWorldFailure('expected nonzero exit, missing index.html and an offer to make a file listing page', `observed exit ${missingCode}, stdout ${JSON.stringify(missingOut)}, stderr ${JSON.stringify(missingErr)}`);
    ctx.recorder.event('missing-index', { refused: true });
    return { ok: true };
  },
}];
