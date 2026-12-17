import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { SimWorldScenario } from '../types.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const pack = new URL('../../worlds/packs/pwa/hot-file-split-elanstage-e99c8a.yaml', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-ELANSTAGE-E99C8A',
  title: 'An unrelated live organ leaves the current chat in place',
  async run(ctx) {
    const { policy } = parse(await Bun.file(pack).text()) as { policy: { testFile: string; testName: string } };
    const child = Bun.spawn([process.execPath, 'test', policy.testFile, '-t', policy.testName], {
      cwd: repoRoot,
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    const output = stdout + stderr;
    const passed = exitCode === 0 && output.includes(`(pass) ${policy.testName}`);
    ctx.recorder.event('pwa.elanstage.unrelated-organ', { exitCode, passed });
    return passed ? { ok: true } : { ok: false, reason: 'unrelated-organ', diff: output };
  },
}];
