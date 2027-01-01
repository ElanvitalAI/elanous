import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'fu-edge-win-native-vault-export',
  title: 'Organization cloud scope via the shipped CLI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'scope');
    mkdirSync(root, { recursive: true });
    const run = (names: string[]) => simCli([
      '--test', root, '--config-dir', root, 'secret', 'backup', 'request-org-scope',
      '--bucket', 'synthetic-bucket', '--names', ...names,
    ], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['secret', 'backup', 'request-org-scope']] });
    const first = await run(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY']);
    assert.equal(first.exitCode, 0, `first CLI request failed: ${first.stderr}`);
    assert.match(first.stdout, /cloud-scope\topen/);
    const second = await run(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
    assert.equal(second.exitCode, 0, `repeat CLI request failed: ${second.stderr}`);
    const cards = new DecisionLedger({ stateDir: root }).list({ status: 'all' });
    assert.equal(cards.length, 1);
    assert.equal(cards[0]?.category, 'secret');
    assert.ok(cards[0]?.scqa.s.includes('ANTHROPIC_API_KEY, OPENAI_API_KEY'));
    const invalid = await run(['INVALID\nNAME']);
    assert.equal(invalid.exitCode, 1);
    assert.match(invalid.stderr, /BACKUP_CLOUD_SCOPE_INVALID/);
    assert.equal(new DecisionLedger({ stateDir: root }).list({ status: 'all' }).length, 1);
    ctx.recorder.event('scope.request.checked', { requests: 3, cards: 1 });
    return { ok: true };
  },
}];
