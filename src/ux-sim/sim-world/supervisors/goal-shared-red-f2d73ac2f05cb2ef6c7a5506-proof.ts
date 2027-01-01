import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-F2D73AC2F05CB2EF6C7A5506-PROOF',
  title: 'RLA rehearsal same-run gate repair',
  async run(ctx) {
    const test = Bun.spawn([process.execPath, 'test', 'scripts/release-loop/rla-rehearsal-incident-sim-b.test.ts', '-t',
      'RLA rehearsal incident SIM-B uses release.gate.failed ARG append and same-run wake in live mode'], {
      cwd: resolve(import.meta.dir, '../../../..'),
      env: { ...process.env, TMPDIR: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' }, stdout: 'pipe', stderr: 'pipe',
    });
    const [exit, stdout, stderr] = await Promise.all([test.exited, new Response(test.stdout).text(), new Response(test.stderr).text()]);
    if (exit !== 0 || !stderr.includes('1 pass') || !stderr.includes('0 fail'))
      return { ok: false, reason: 'SIM-B check failed', diff: `${stdout}\n${stderr}` };
    const line = stdout.split('\n').find(item => item.startsWith('{"scenario":"rla-rehearsal-incident-sim-b"'));
    if (!line) return { ok: false, reason: 'SIM-B receipt missing', diff: stdout };
    const receipt = JSON.parse(line);
    ctx.recorder.event('rla-rehearsal', receipt);
    if (receipt.event !== 'release.gate.failed' || receipt.appendCount !== 1 || receipt.mode !== 'live')
      return { ok: false, reason: 'Live ARG append missing', diff: line };
    if (receipt.status !== 'done' || receipt.gateVisits !== 2 || receipt.repairVisits !== 1 ||
        receipt.processRestart !== false || receipt.resumeCli !== false ||
        !Array.isArray(receipt.gateExecutionIds) || new Set(receipt.gateExecutionIds).size !== 2)
      return { ok: false, reason: 'Same-run wake missing', diff: line };
    if (receipt.unrelatedPr?.number !== 80422 || receipt.unrelatedPr?.head !== 'cccccccccccccccccccccccccccccccccccccccc' ||
        receipt.unrelatedPr?.headRefName !== 'feature/unrelated' || JSON.stringify(receipt.unrelatedPr?.files) !== '["src/unrelated.ts"]')
      return { ok: false, reason: 'Unrelated pull request changed', diff: line };
    return { ok: true };
  },
}];
