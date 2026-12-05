// CLI-SPAWN-LIGHT — `eln hq fence --role <r> -- <cmd…>` registered from one place, so the full command tree (src/index.ts)
// and the light lane (src/light-cli.ts) share the same door. Every fenced crontab line pays this boot once per fire (the
// trigger tick: every 2 min); the full tree costs ~3,960 modules · ~2.5 CPU-s, this registrar ~160 modules · ~0.1 CPU-s.
import type { Command } from 'commander';
import { CliUserError } from '../cli/cli-user-error.js';

export function registerHqFenceCommand(hqCmd: Command): void {
  hqCmd.command('fence').description('이 호스트가 임대를 쥐었을 때만 명령 실행(아니면 건너뜀 · exit 0)')
    .requiredOption('--role <role>', 'telegram-poller|cron|seat-loop|release-run|conatus|git-push')
    .argument('<command...>', '-- 뒤의 명령')
    .action(async (command: string[], opts: { role: string }) => {
      const { FENCE_ROLES, hqFenceRun } = await import('./hq.js');
      if (!(FENCE_ROLES as readonly string[]).includes(opts.role)) throw new CliUserError(`hq fence: unknown role ${opts.role}`, FENCE_ROLES.join('|'));
      try { await (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('hq'); } catch { /* observation is fail-soft */ }
      process.exitCode = hqFenceRun(opts.role as 'cron', command);
    });
}
