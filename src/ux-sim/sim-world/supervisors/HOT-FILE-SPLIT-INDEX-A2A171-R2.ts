import { withFakeBins } from '../../fake-bin.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-INDEX-A2A171-R2',
  title: 'Agent mission review statistics and watch retain independent CLI actions',
  async run(ctx) {
    const options = {
      stateRoot: ctx.universeRoot,
      allowPaths: [['agent-mission', 'review-watch'], ['agent-mission', 'review-stats']],
    };
    const watch = () => simCli(['agent-mission', 'review-watch', '--once', '--dry-run'], options);
    const stats = await withFakeBins({ gh: { stdout: '[]\n' } }, () =>
      simCli(['agent-mission', 'review-stats', '--json'], options));
    const empty = await withFakeBins({ gh: { stdout: '[]\n' } }, watch);
    const denied = await withFakeBins({ gh: { stderr: 'HTTP 401: Bad credentials\n', exitCode: 1 } }, watch);
    ctx.recorder.event('agent-mission.review', {
      stats: stats.stdout, empty: empty.stdout, denied: denied.stderr, codes: [stats.exitCode, empty.exitCode, denied.exitCode],
    });
    if (stats.exitCode !== 0 || JSON.parse(stats.stdout).total !== 0) {
      return { ok: false, diff: 'Fresh review statistics must report zero outcomes' };
    }
    if (empty.exitCode !== 0 || !empty.stdout.includes('scanned=0 triggered=0')) {
      return { ok: false, diff: 'An empty PR list must complete one cycle without triggering a review' };
    }
    return denied.exitCode === 1 && denied.stderr.includes('목록 조회 실패 (auth): gh auth login') && !denied.stdout.includes('scanned=')
      ? { ok: true }
      : { ok: false, diff: 'Authentication failure must report login guidance without a successful scan' };
  },
}];
