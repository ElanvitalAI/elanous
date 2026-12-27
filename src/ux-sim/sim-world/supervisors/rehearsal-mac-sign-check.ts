import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { runMacSignCheckCli } from '../../../../scripts/release-loop/desktop-mac-sign-check.js';
import type { CommandRunner } from '../../../../scripts/release-loop/node-verdict.js';
import {
  createRehearsal,
  loadRun,
  rehearsalKey,
  rehearsalReceiptPath,
  tickRelease,
  type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';
import { fakeMacSigning } from '../release/mac-sign-fake.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

const id = 'REHEARSAL-MAC-SIGN-CHECK';

export async function runMacSignCheckRehearsalProbe(root = tmpdir(), loginSuccess = false) {
  const stateRoot = mkdtempSync(join(root, 'rehearsal-mac-sign-'));
  const prevState = process.env.ELANOUS_STATE_DIR;
  const prevConfig = getElanousConfigDirOverride();
  const prevConfigSource = getElanousConfigDirOverrideSource();
  process.env.ELANOUS_STATE_DIR = stateRoot;
  setElanousConfigDir(stateRoot);
  try {
    const version = '0.4.25';
    const rk = rehearsalKey(version);
    const policy = desktopReleasePolicy().mac_sign;
    const identity = `${policy.identity_prefix} Scene (SIM0000001)`;
    const secret = 'scene-password-secret';
    let now = new Date('2026-12-23T12:00:00.000Z');
    const clock = {
      cutAt: '2026-12-23T14:00:00.000Z',
      publishAt: '2026-12-23T16:00:00.000Z',
      rehearsalAt: '2026-12-23T13:00:00.000Z',
    };
    const planOptions = {
      repo: join(stateRoot, 'repo'),
      versionNotes: join(stateRoot, 'notes.md'),
      pregateHosts: ['sim-host'],
      pregateHost: 'sim-host',
    };
    mkdirSync(planOptions.repo, { recursive: true });
    writeFileSync(planOptions.versionNotes, '# notes\n');
    createRehearsal(stateRoot, { version, clock }, now, planOptions);

    const runCmd: CommandRunner = (command, args) => {
      if (command === 'eln') {
        return {
          status: 0,
          stderr: '',
          stdout: [
            [policy.identity_secret, identity],
            [policy.keychain_secret, '/scene/release.keychain-db'],
            [policy.notary_profile_secret, 'scene'],
            [policy.keychain_password_secret, secret],
          ].map(([name, value]) => `export ${name}='${value}'`).join('\n'),
        };
      }
      if (command === 'security') {
        return {
          status: 0,
          stderr: '',
          stdout: args.includes('-v') ? '0 valid identities found' : `  1) ABCD "${identity}" (CSSMERR_TP_NOT_TRUSTED)`,
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    };

    let pid = 1000;
    const launchEvents: string[] = [];
    const signing = fakeMacSigning(policy);
    const pendingMacCheck: Promise<void>[] = [];
    const deps: ExecDeps = {
      now: () => now,
      stateRoot,
      mode: () => 'live',
      probes: {
        now: () => now,
        watch: async () => null,
        mtimeMs: () => null,
        readJson: () => null,
        readLines: () => [],
        cells: async () => [],
        idleSeats: async () => [],
        landedCount: async () => 0,
        handsUpCount: async () => 0,
        publishedVersions: async () => [],
        installedVersion: async () => null,
      },
      detect: async () => null,
      start: (step, _cmd, logPath, rcPath) => {
        const p = ++pid;
        writeFileSync(logPath, `start ${step.id}\n`);
        if (step.id === 'mac-sign-check') {
          const stepReceipt = join(dirname(rcPath), `${step.id}.receipt.json`);
          if (loginSuccess) {
            let argv: string[] = [];
            const launchctl = (args: string[]) => {
              launchEvents.push(args[0]!);
              if (args[0] === 'managername') return { status: 0, stdout: 'Background', stderr: '' };
              if (args[0] === 'print') return args[1]!.includes('/ai.elanous.release-login.')
                ? { status: 113, stdout: '', stderr: 'Could not find service' }
                : { status: 0, stdout: '', stderr: '' };
              if (args[0] === 'bootstrap') {
                // launchd is the external machine boundary: execute its actual shell command from the plist.
                const plist = readFileSync(args[2]!, 'utf8');
                const program = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)?.[1] ?? '';
                argv = [...program.matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => m[1]!.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
                launchEvents.push(`argv:${argv.length}`);
                return { status: 0, stdout: '', stderr: '' };
              }
              if (args[0] === 'kickstart') {
                pendingMacCheck.push(runMacSignCheckCli(stepReceipt, {
                  session: { platform: 'darwin', launchctl: () => ({ status: 0, stdout: 'Aqua', stderr: '' }) },
                  run: (command, args) => signing.handle(command, args) ?? { status: 1, stdout: '', stderr: 'unexpected command' },
                  runInput: signing.runInput, log: () => {}, logError: () => {},
                }).then(code => { writeFileSync(argv[3]!, String(code)); }));
                return { status: 0, stdout: '', stderr: '' };
              }
              return { status: 0, stdout: '', stderr: '' };
            };
            pendingMacCheck.push(runMacSignCheckCli(stepReceipt, {
              session: { platform: 'darwin', env: { NODE_ENV: 'test' }, launchctl, pollMs: 1, write: () => {} },
              run: (command, args) => signing.handle(command, args) ?? { status: 1, stdout: '', stderr: 'unexpected command' },
              runInput: signing.runInput,
              log: () => {}, logError: () => {},
            }).then(code => { writeFileSync(rcPath, `${code}\n`); }));
          } else pendingMacCheck.push(
            runMacSignCheckCli(stepReceipt, {
              run: runCmd,
              runInput: () => ({ status: 0 }),
              runInSession: async () => null,
              logError: () => {},
              secrets: { [policy.keychain_password_secret]: secret },
            }).then(code => {
              writeFileSync(rcPath, `${code}\n`);
            }),
          );
        } else {
          writeFileSync(rcPath, '0\n');
        }
        return p;
      },
      alive: () => false,
      post: () => 'msg#1',
      planOptions,
    };

    now = new Date('2026-12-23T13:00:00.000Z');
    for (let m = 0; m < 60; m += 1) {
      await tickRelease(rk, deps);
      await Promise.all(pendingMacCheck.splice(0));
      now = new Date(now.getTime() + 60_000);
    }

    const run = loadRun(stateRoot, rk)!;
    const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(version), 'utf8')) as {
      ok: boolean;
      steps: { step: string; status: string; exit: number | null; warnings: string[] }[];
    };
    const macRow = receipt.steps.find(s => s.step === 'mac-sign-check');
    return { done: run.done, hardStop: run.hardStop, ok: receipt.ok, macRow, secret, launchEvents, signingCommands: signing.argv.map(a => a[0]), unlocks: signing.unlocks.length };
  } finally {
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    if (prevConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevConfig, prevConfigSource);
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Rehearsal mac-sign-check records the safe refusal reason in the rehearsal receipt row without leaking secrets',
  async run(ctx) {
    const out = await runMacSignCheckRehearsalProbe(ctx.universeRoot);
    ctx.recorder.event('release.rehearsal.mac-sign-check', { ok: out.ok, macRow: out.macRow });
    const warnings = out.macRow?.warnings ?? [];
    const ok = out.done === true
      && out.hardStop === null
      && out.ok === false
      && out.macRow?.exit === 1
      && warnings.some(w => w.includes('CSSMERR_TP_NOT_TRUSTED'))
      && warnings.every(w => !w.includes(out.secret));
    if (!ok) return { ok: false, reason: 'mac-sign-check-receipt-missing-reason', diff: JSON.stringify(out) };
    const success = await runMacSignCheckRehearsalProbe(ctx.universeRoot, true);
    const passed = success.done === true && success.hardStop === null && success.ok === true
      && success.macRow?.exit === 0 && success.macRow?.status === 'done'
      && success.launchEvents.includes('bootstrap') && success.launchEvents.includes('bootout')
      && success.signingCommands.includes('codesign') && success.unlocks > 0;
    return passed ? { ok: true } : { ok: false, diff: `expected cron launchd signing and successful receipt, observed ${JSON.stringify(success)}` };
  },
}];
