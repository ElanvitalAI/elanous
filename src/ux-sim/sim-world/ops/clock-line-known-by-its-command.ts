// CLOCK-LINE-KNOWN-BY-ITS-COMMAND — Recognize existing clock line by command and state root
import { Command } from 'commander';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { registerTriggerCommands, TRIGGER_TICK_MARKER } from '../../../loops/trigger-cli.js';
import { findTickDriverLine } from '../../../kit/judge-queue/presence.js';
import { planFederationUp, stepLine } from '../../../federation/up-plan.js';
import { startTriggerPulse } from '../../../loops/trigger-pulse.js';
import { appendBeat, beatLedgerPath, makeBeat } from '../../../kit/heartbeat/index.js';
import { parseWorkspaceConfig } from '../../../els/workspace-config.js';

export const ID = 'CLOCK-LINE-KNOWN-BY-ITS-COMMAND';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Recognize existing clock line by command and state root',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'clock-cmd-'));
      const otherRoot = `${root}-other`;
      const failures: string[] = [];
      const check = (label: string, seen: unknown, expected: unknown): void => {
        if (JSON.stringify(seen) !== JSON.stringify(expected)) {
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(seen)}`);
        }
      };

      const runInstall = async (
        schedules: Array<{ id: string; enabled?: number | boolean; command?: string | null; command_full?: string | null; raw?: string | null }> | { error: string },
      ) => {
        const calls: Array<Record<string, unknown>> = [];
        const logs: string[] = [];
        const errors: string[] = [];
        const origLog = console.log;
        const origErr = console.error;
        const priorExit = process.exitCode;
        console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
        console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
        process.exitCode = 0;
        try {
          const p = new Command().exitOverride();
          registerTriggerCommands(p.command('loop'), {
            root: resolve(import.meta.dir, '../../../..'),
            stateRoot: root,
            configDir: join(root, 'cfg'),
            scheduleManage: async (args) => {
              calls.push(args);
              if (args.action === 'list') return Array.isArray(schedules) ? { schedules } : schedules;
              return { created: 'line' };
            },
          });
          await p.parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
          const exitCode = process.exitCode ?? 0;
          return { calls, parsed: logs.length ? JSON.parse(logs.at(-1)!) as Record<string, unknown> : null, errors, exitCode };
        } finally {
          console.log = origLog;
          console.error = origErr;
          process.exitCode = priorExit ?? 0;
        }
      };

      // C1: another mark on the same state root -> install adds no second line and says which line it found
      const hqLine = `*/2 * * * * /home/op/.elanous/bin/hq-fence cron 'cd /r && bun bin/elanous.mjs loop trigger tick --state-root ${root} --json >/dev/null 2>&1' # HQ-RETURN-1205`;
      const c1 = await runInstall([{ id: 'hq-1', enabled: 1, command: hqLine.slice(0, 120), command_full: hqLine, raw: hqLine }]);
      ctx.recorder.event('c1.install-other-mark', { actions: c1.calls.map(c => c.action), parsed: c1.parsed });
      check('C1 does not create a second line', c1.calls.map(c => c.action), ['list']);
      check('C1 reports installed=false', c1.parsed?.installed, false);
      check('C1 reports which line it found', c1.parsed?.lines, [hqLine]);

      // Edge: another state root under another mark (or even TRIGGER_TICK_MARKER) does not block this root's install
      const otherLine = `*/2 * * * * bun bin/elanous.mjs loop trigger tick --state-root ${otherRoot} --json # ${TRIGGER_TICK_MARKER}`;
      const otherRes = await runInstall([{ id: 'other-1', enabled: 1, command: otherLine, command_full: otherLine, raw: otherLine }]);
      check('Edge different state-root installs its own line', otherRes.calls.map(c => c.action), ['list', 'create']);

      // Edge: failed schedule list is not treated as empty crontab
      const failedList = await runInstall({ error: 'crontab unreadable' });
      check('Edge failed list sets non-zero exitCode and does not create', [failedList.exitCode, failedList.calls.map(c => c.action)], [1, ['list']]);

      // E1 / U1: federation up recognizes the HQ-RETURN-1205 crontab line and names it as the clock driver
      const crontabText = `# comment\n${otherLine}\n${hqLine}\n`;
      const foundDriver = findTickDriverLine(crontabText, root, TRIGGER_TICK_MARKER);
      check('U1 findTickDriverLine finds matching state-root line under another mark', foundDriver, hqLine);

      const parsedFed = parseWorkspaceConfig(
        `version: 1\nspaces:\n  GRD:\n    coordinator: TC\n    seats: [TC]\nloops:\n  guardian:\n    space: GRD\nseats:\n  TC:\n    runtime: eln\n    host: local\n    cwd: ${JSON.stringify(root)}\n`,
        join(root, 'federation.yaml'),
        root,
      );
      if (!parsedFed.config) return simWorldFailure(`parseWorkspaceConfig failed: ${parsedFed.errors.join('; ')}`, 'parseWorkspaceConfig failed');
      const steps = planFederationUp(parsedFed.config, {
        localHost: 'mac',
        services: {},
        tickDriver: foundDriver !== null,
        ...(foundDriver ? { tickDriverLine: foundDriver } : {}),
        loops: { guardian: { registered: true, state: 'alive', ageMin: 1, names: ['GRD'] } },
        workspaces: [{ id: 'w1', name: 'GRD' }],
        panes: [{ host: 'mac', workspace: 'GRD', tab: 't1', pane: 'p1', seat: 'TC', state: 'active' }],
      });
      const driverStep = steps.find(s => s.kind === 'tick-driver');
      check('E1 federation up tick-driver step is ok', driverStep?.action, 'ok');
      check('E1 federation up names the crontab line as the clock driver', driverStep ? stepLine(driverStep) : '', `= loop tick driver (${hqLine}) present`);

      // E1: when both crontab and daemon can run the clock, a round started by one inside the interval is not started again by the other
      const beatNow = new Date();
      appendBeat(makeBeat({ name: 'trigger-tick', saw: 0, everyMin: 2, last: beatNow.toISOString() }, beatNow), beatLedgerPath(root));
      const daemonRan: string[] = [];
      const pulse = startTriggerPulse({
        stateRoot: () => root,
        schedules: () => [{ enabled: 1, command: `${hqLine} # ${TRIGGER_TICK_MARKER}`, raw: `${hqLine} # ${TRIGGER_TICK_MARKER}` }],
        spawn: async (cmd) => { daemonRan.push(cmd); return { code: 0 }; },
        policy: { everySec: 3600, minGapSec: 60, crontabIfStaleSec: 7200 },
      });
      const daemonDecision = await pulse.beat();
      pulse.stop();
      check('E1 daemon skips round already started inside interval', [daemonDecision, daemonRan.length], ['fresh', 0]);

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 0, costUsd: 0, timeMs: 1 });
      return failures.length ? simWorldFailure(failures.join('\n'), failures[0]!) : { ok: true };
    },
  },
];
