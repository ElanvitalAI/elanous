import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installTelegramService, renderTelegramServiceFile } from '../../../telegram-service.js';
import { prepareTelegramService } from '../../../telegram-service-preserve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SERVICES-MOVE-TO-NEW-INSTALL-PROOF',
  title: 'Telegram installation preserves service settings or refuses an unreadable definition',
  async run(ctx) {
    for (const platform of ['darwin', 'linux'] as const) {
      const home = join(ctx.universeRoot, platform);
      const file = renderTelegramServiceFile({ platform, home, logDir: join(home, 'logs'), command: ['/new/bun', '/new/eln', 'telegram', 'run'] })!;
      const old = platform === 'darwin'
        ? file.content.replace('/new/bun', '/old/bun').replace('    <string>telegram</string>', '    <string>--config-dir</string>\n    <string>/state &amp; space</string>\n    <string>--state-root=/other</string>\n    <string>telegram</string>')
          .replace('</dict>\n</plist>', '  <key>EnvironmentVariables</key>\n  <dict><key>TOKEN</key><string>value &amp; more</string><key>OTHER</key><string>two</string></dict>\n</dict>\n</plist>')
        : file.content.replace('/new/bun', '/old/bun').replace(' telegram run', ' --config-dir "/state space" --state-root=/other telegram run')
          .replace('\n[Install]', '\nEnvironment="TOKEN=value & more"\nEnvironment=OTHER=two\n\n[Install]');
      mkdirSync(join(file.path, '..'), { recursive: true });
      writeFileSync(file.path, old);
      const calls: string[] = [];
      const deps = {
        exists: existsSync, readFile: (p: string) => readFileSync(p, 'utf8'), writeFile: (p: string, text: string) => writeFileSync(p, text),
        mkdir: (p: string) => { mkdirSync(p, { recursive: true }); }, rename: renameSync, chmod: chmodSync,
        run: (command: string) => { calls.push(command); return { status: 0, stderr: '' }; },
      };
      const preview = prepareTelegramService(file, deps.readFile);
      const result = installTelegramService(file, 'standalone', 501, deps);
      assert.equal(result.ok, true, result.reason);
      const installed = readFileSync(file.path, 'utf8');
      assert.equal(installed, preview.content);
      for (const fragment of ['--config-dir', '--state-root=/other', 'TOKEN', 'value &amp; more', 'OTHER', 'two']) {
        assert.ok(installed.includes(platform === 'linux' ? fragment.replace('&amp;', '&') : fragment), fragment);
      }
      const before = readFileSync(file.path);
      calls.length = 0;
      const refused = installTelegramService(file, 'standalone', 501, { ...deps, readFile: () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); } });
      assert.equal(refused.ok, false);
      assert.match(refused.reason, /cannot read.*arguments or environment/);
      assert.deepEqual(readFileSync(file.path), before);
      assert.deepEqual(calls, []);
      ctx.recorder.event('telegram.install', { platform, preserved: true, unreadableRefused: true });
    }
    return { ok: true };
  },
}];
