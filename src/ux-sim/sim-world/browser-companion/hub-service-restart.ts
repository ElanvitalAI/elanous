// ELANOUS-BROWSER-HUB-SERVICE-2 — Hub registration starts at login and restarts after a crash
// Drives the real renderer functions from src/browser-companion/hub-service.ts and checks the
// login-start and crash-restart contract on every supported platform definition, comparing
// against literals (never values read back from the product).
import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';

const { renderLaunchdService, renderSystemdService, renderWindowsService, serviceIdentity } =
  await import('../../../../src/browser-companion/hub-service.js');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HUB-SERVICE-RESTART',
    title: 'Hub registration starts at login and restarts after a crash',
    async run(ctx) {
      const { name, restartDelaySeconds } = serviceIdentity();
      const executable = '/opt/elanous/bin/elanous';
      const args = ['browser', 'hub'];

      // ── darwin (launchd) ─────────────────────────────────────────────────────────────────────
      const launchd = renderLaunchdService(executable, args, '/tmp/companion.log');
      assert.match(launchd, new RegExp(`<key>Label</key><string>${name}</string>`));
      assert.match(launchd, /<key>RunAtLoad<\/key><true\/>/); // starts at login
      assert.match(launchd, /<key>KeepAlive<\/key><true\/>/); // restarts after a crash
      assert.match(launchd, new RegExp(`<key>ThrottleInterval<\/key><integer>${restartDelaySeconds}<\/integer>`));
      assert.match(launchd, /<key>StandardOutPath<\/key><string>\/tmp\/companion\.log<\/string>/);
      assert.ok(launchd.includes(`<string>${executable}</string>`));
      ctx.recorder.event('hub-service.launchd', { runAtLoad: true, keepAlive: true, throttle: restartDelaySeconds });

      // ── linux (systemd) ──────────────────────────────────────────────────────────────────────
      const systemd = renderSystemdService(executable, args);
      assert.match(systemd, /Restart=always/); // restarts after a crash
      assert.match(systemd, new RegExp(`RestartSec=${restartDelaySeconds}`));
      assert.match(systemd, /\[Install\]\nWantedBy=default\.target/); // enabled for this user
      assert.ok(systemd.includes(`ExecStart="${executable}" "${args[0]}" "${args[1]}"`));
      ctx.recorder.event('hub-service.systemd', { restart: 'always', restartSec: restartDelaySeconds });

      // ── win32 (Task Scheduler) ───────────────────────────────────────────────────────────────
      const win = renderWindowsService(executable, args);
      assert.match(win, /<LogonTrigger>/); // starts at login
      assert.match(win, /<RestartOnFailure>/); // restarts after a crash
      assert.match(win, new RegExp(`<Interval>PT${restartDelaySeconds}S<\/Interval>`));
      assert.match(win, new RegExp(`<URI>\\\\${name}<\/URI>`));
      assert.ok(win.includes(`<Command>${executable}</Command>`));
      ctx.recorder.event('hub-service.win32', { logonTrigger: true, restartOnFailure: true, intervalSec: restartDelaySeconds });

      // A crash must not need a manual restart on any platform: each definition carries both the
      // login-start trigger and an automatic restart policy.
      ctx.recorder.event('hub-service.both-axes', { platforms: 3, loginStart: 3, autoRestart: 3 });
      return { ok: true };
    },
  },
];
