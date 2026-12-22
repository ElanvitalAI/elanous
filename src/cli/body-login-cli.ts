// BODY-LOGIN-ASIDE — `eln body login <host> <agy|claude|grok>` (src/kit/body-login · graphs/policies/body-login.yaml).
import type { Command } from 'commander';

export function registerBodyCommands(program: Command): void {
  program.command('auth').description('Sign in through the Elanous browser')
    .command('device <provider>').requiredOption('--host <host>', 'target host')
    .action(async (provider: string, options: { host: string }) => {
      const { callDesktopBrowser } = await import('../tool-runtime/desktop-browser-runtimes.js');
      const reply = await callDesktopBrowser('desktop_browser_device_auth', { provider, host: options.host });
      const result = typeof reply.result === 'string' && ['signed-in', 'refused', 'handoff', 'failed', 'daily-cap', 'busy', 'unsupported'].includes(reply.result) ? reply.result : 'unavailable';
      console.log(JSON.stringify({ result, ...(result === 'handoff' ? { card: 'Open the Elanous browser to continue sign-in.' } : {}) }));
      process.exitCode = result === 'signed-in' ? 0 : 1;
    });
  const body = program.command('body').description('Subscription bodies on hosts (agy · claude · grok) — sign-in door');
  body.command('manifest').description('Policy manifest; null capability means no live runtime advertisement')
    .option('--json').action(async () => {
      const { bodyManifest } = await import('../worker/body-picker.js');
      const { loadWorkerFleetPolicy } = await import('../worker/fleet-policy.js');
      const { writeStdoutJson } = await import('./stdout-json.js');
      await writeStdoutJson(JSON.stringify({ schema: 'body-manifest@1', source: 'policy', bodies: bodyManifest(loadWorkerFleetPolicy(), []) }, null, 2) + '\n');
    });
  body.command('login <host> <body>')
    .description('Sign a subscription body into a host: the CLI\'s own sign-in → approve in the Elanous browser → loopback relay → verify → tag body:<b>=ok')
    .option('--account <email>', 'account to pick in the browser (default: the account this machine\'s own agy uses)')
    .option('--install', 'run the configured vendor installer if the body is missing')
    .option('--force', 'sign in again even when the probe already passes')
    .option('--no-notify', 'do not send the CEO line on a human step (print it only)')
    .option('--no-tag', 'do not write the host registry tag')
    .option('--json', 'print the receipt as JSON')
    .action(async (host: string, name: string, o: { account?: string; force?: boolean; install?: boolean; notify?: boolean; tag?: boolean; json?: boolean }) => {
      const { isBodyName, loadBodyLoginPolicy, receiptLine, runBodyLogin, BODY_NAMES } = await import('../kit/body-login/index.js');
      if (!isBodyName(name)) { console.error(`unknown body «${name}» (${BODY_NAMES.join(' · ')})`); process.exitCode = 2; return; }
      const { livePorts, resolveAccount } = await import('../kit/body-login/live.js');
      const policy = loadBodyLoginPolicy();
      const account = resolveAccount(policy, o.account ?? null);
      const receipt = await runBodyLogin({ host, body: name, account, force: !!o.force, install: !!o.install, notify: o.notify !== false, tag: o.tag !== false }, livePorts(policy), policy);
      try {
        const { debug } = await import('../debug/log.js');
        debug.log('body-login', receipt.outcome, { host, body: name, step: receipt.step, browser: receipt.browser, reason: receipt.reason, tag: receipt.tag, notified: !!receipt.notified }, { level: receipt.outcome === 'failed' ? 'warn' : 'info' });
      } catch { /* observation never breaks the door */ }
      if (o.json) console.log(JSON.stringify(receipt, null, 2));
      else {
        console.log(receiptLine(receipt));
        for (const s of receipt.steps) console.log(`  ${s.ok ? '✓' : '✗'} ${s.step.padEnd(7)} ${String(s.ms).padStart(6)}ms  ${s.detail}`);
        if (receipt.tag) console.log(`  registry: ${receipt.tag}`);
        if (receipt.notified) console.log(`  CEO: ${receipt.notified}`);
      }
      process.exitCode = receipt.outcome === 'ok' || receipt.outcome === 'already' ? 0 : receipt.outcome === 'needs-human' ? 3 : 1;
    });
}
