import { strict as assert } from 'node:assert';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCodexCli, checkCodexLogin } from '../../../kit/codex-exec/index.js';
import { spawnCodexAppServer } from '../../../acp/codex-app-server-client.js';
import { SubscriptionCli } from '../../../kit/higgsfield/subscription-cli.js';
import { loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { SERVICE_KEY_CATALOG } from '../../../setup/service-key-catalog.js';
import policy from '../../../../graphs/policies/customer-cli-env.yaml';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-CLI-GETS-ONLY-NAMED-ELANOUS-VALUES',
  title: 'Customer CLI environment is bounded by policy',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'cli-env');
    await mkdir(dir, { recursive: true });
    const executable = join(dir, 'fake-cli');
    const output = join(dir, 'higgsfield-env');
    await writeFile(executable, '#!/bin/sh\nif [ "$1" = app-server ]; then /usr/bin/env; exit 0; fi\nif [ -n "$HIGGSFIELD_RECORD" ]; then /usr/bin/env > "$HIGGSFIELD_RECORD"; printf "{\\"logged_in\\":true}"; else /usr/bin/env; fi\n');
    await chmod(executable, 0o755);
    const input = { NODE_ENV: 'test' as const, HOME: dir, PATH: '/usr/bin:/bin', ELANOUS_BOOTH_CODEX_BIN: executable,
      ELANOUS_UNRELATED_FUTURE_VALUE: 'private-fixture', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      ANTHROPIC_API_KEY: 'other', HIGGSFIELD_API_KEY: 'higgs-own', OPENROUTER_API_KEY: 'other',
      GITHUB_TOKEN: 'user-fixture', AWS_SECRET_ACCESS_KEY: 'aws-fixture', HTTPS_PROXY: 'proxy-fixture' };
    const futureKey = 'SIMKIT_FUTURE_PROVIDER_KEY';
    const catalog = SERVICE_KEY_CATALOG as unknown as Array<{ envNames: string[] }>;
    catalog.push({ envNames: [futureKey] });
    policy.elanous_allow.push('ELANOUS_SIMKIT_NAMED_SETTING');
    try {
      Object.assign(input, { [futureKey]: 'future', ELANOUS_SIMKIT_NAMED_SETTING: 'named', ELANOUS_SIMKIT_FUTURE_SETTING: 'future-setting' });
      const check = (text: string, own: boolean) => {
        const rows = text.split('\n');
        assert(!rows.some(row => /^ELANOUS_(UNRELATED_FUTURE_VALUE|SIMKIT_FUTURE_SETTING)=/i.test(row)), 'unrelated ELANOUS_ name reached CLI');
        assert(rows.includes('ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1'), 'named Elanous value missing');
        assert(rows.includes('ELANOUS_SIMKIT_NAMED_SETTING=named'), 'new named Elanous value missing');
        assert(!rows.some(row => row.startsWith(`${futureKey}=`)), 'new key-list value reached CLI');
        assert(!rows.some(row => /^(ANTHROPIC_API_KEY|OPENROUTER_API_KEY)=/i.test(row)), 'other provider key reached CLI');
        assert.equal(rows.includes('HIGGSFIELD_API_KEY=higgs-own'), own, 'own key policy mismatch');
        for (const row of ['GITHUB_TOKEN=user-fixture', 'AWS_SECRET_ACCESS_KEY=aws-fixture', 'HTTPS_PROXY=proxy-fixture']) assert(rows.includes(row), 'customer setting missing');
      };
      const result = await runCodexCli(['exec', '--', 'fixture'], { env: input });
      check(result.stdout, false);
      assert.equal(await checkCodexLogin({ env: input }), 'login');
      const app = spawnCodexAppServer({ codexBinary: executable, cwd: dir, env: input });
      let appOutput = '';
      app.child.stdout.on('data', data => { appOutput += String(data); });
      await new Promise<void>((resolve, reject) => { app.child.once('error', reject); app.child.once('close', () => resolve()); });
      check(appOutput, false);
      const saved = { ...process.env };
      Object.assign(process.env, input, { HIGGSFIELD_RECORD: output });
      try {
        const policy = loadHiggsfieldPolicy();
        const cli = new SubscriptionCli({ ...policy, cli: { ...policy.cli, executable } });
        await cli.check();
        check(await readFile(output, 'utf8'), true);
        await Promise.all([cli.check(), cli.check()]);
        check(await readFile(output, 'utf8'), true);
      } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
      }
      ctx.recorder.event('customer-cli-env-checked', { doors: ['codex-exec', 'codex-app-server', 'higgsfield-status'] });
      return { ok: true };
    } finally {
      policy.elanous_allow.pop();
      catalog.pop();
    }
  },
}];
