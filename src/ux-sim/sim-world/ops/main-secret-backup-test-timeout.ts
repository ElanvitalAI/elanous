// Exercise the registered CLI against isolated state roots, without process startup cost.
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { requestSecretCloudScope } from '../../../secret/sync/generation.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-SECRET-BACKUP-TEST-TIMEOUT',
  title: 'Organization cloud scope stays isolated within budget',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'scope');
    const other = join(ctx.universeRoot, 'other');
    const run = (names: string[]) => simCli(['--test', root, '--config-dir', root, 'secret', 'backup', 'request-org-scope',
      '--bucket', 'synthetic-bucket', '--names', ...names],
    { stateRoot: root, configRoot: root, allowPaths: [['secret', 'backup', 'request-org-scope']] });
    const start = performance.now();
    const first = await run(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']);
    const second = await run(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
    const elapsedMs = performance.now() - start;
    const cards = new DecisionLedger({ stateDir: root }).list({ status: 'all' });
    const isolated = new DecisionLedger({ stateDir: other }).list({ status: 'all' }).length === 0;
    const invalid = (bucket: string, names: string[]) => {
      try { requestSecretCloudScope(root, bucket, names); return false; }
      catch (error) { return String(error).includes('BACKUP_CLOUD_SCOPE_INVALID'); }
    };
    const validation = invalid('synthetic-bucket', ['INVALID\nNAME'])
      && invalid('synthetic-bucket', ['OPENAI_API_KEY', 'OPENAI_API_KEY'])
      && ['ab', '192.168.1.1', 'goog-backup', 'google-backup', 'g00gle-backup', 'bad..bucket', '-bad-bucket', `${'a'.repeat(64)}.example`]
        .every(bucket => invalid(bucket, ['OPENAI_API_KEY']));
    const another = requestSecretCloudScope(root, 'synthetic-bucket', ['OPENAI_API_KEY']);
    const ok = first.exitCode === 0 && second.exitCode === 0 && first.stdout.includes('cloud-scope\topen')
      && cards.length === 1 && cards[0]?.category === 'secret'
      && cards[0]?.scqa.s.includes('project elanous-ops')
      && cards[0]?.scqa.s.includes('ANTHROPIC_API_KEY, OPENAI_API_KEY')
      && another.id !== cards[0]?.id && new DecisionLedger({ stateDir: root }).list({ status: 'all' }).length === 2
      && isolated && validation && elapsedMs < 60_000;
    ctx.recorder.event('scope.check', { elapsedMs, isolated, validation, ok });
    return ok ? { ok: true } : { ok: false, reason: 'scope isolation, validation, CLI or budget failed', diff: 'scope check failed' };
  },
}];
