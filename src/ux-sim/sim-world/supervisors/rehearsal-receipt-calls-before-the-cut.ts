import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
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
  rehearsalCutVerdict,
  tickRelease,
  type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const id = 'REHEARSAL-RECEIPT-CALLS-BEFORE-THE-CUT';

export async function runMacSignCheckRehearsalProbe(root = tmpdir()) {
  const stateRoot = mkdtempSync(join(root, 'rehearsal-mac-sign-'));
  const prevState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = stateRoot;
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

    const mail: { to: string; body: string }[] = [];
    let pid = 1000;
    let fixed = false;
    const started: string[] = [];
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
        started.push(step.id);
        writeFileSync(logPath, `start ${step.id}\n`);
        if (step.id === 'mac-sign-check' && !fixed) {
          const stepReceipt = join(dirname(rcPath), `${step.id}.receipt.json`);
          pendingMacCheck.push(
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
      post: (to, _kind, body) => { mail.push({ to, body }); return 'msg#1'; },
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
    const beforeHold = rehearsalCutVerdict(receipt, null).hold;
    now = new Date('2026-12-23T13:30:00.000Z');
    fixed = true;
    started.length = 0;
    const program = new Command();
    const release = program.command('release');
    registerReleaseGraphCommands(release, { stateRoot, exec: () => deps, sleep: async () => { now = new Date(now.getTime() + 60_000); } });
    await program.parseAsync(['release', 'graph', 'remeasure', version, 'mac-sign-check'], { from: 'user' });
    const after = JSON.parse(readFileSync(rehearsalReceiptPath(version, stateRoot), 'utf8')) as { ok: boolean; productFailures: string[]; steps: { step: string; exit: number | null }[] };
    return { done: run.done, hardStop: run.hardStop, ok: receipt.ok, macRow, secret, mail, beforeHold, after, afterHold: rehearsalCutVerdict(after, null).hold, started };
  } finally {
    if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = prevState;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A blocking rehearsal receipt calls the release owner',
  async run(ctx) {
    const out = await runMacSignCheckRehearsalProbe(ctx.universeRoot);
    const notice = out.mail.find(m => m.to === 'REL' && m.body.includes('mac-sign-check') && m.body.includes('exit 1') && m.body.includes('CSSMERR_TP_NOT_TRUSTED') && m.body.includes('real cut will be blocked'));
    ctx.recorder.event('release.rehearsal.owner-notice', { mail: out.mail });
    const notification = out.done === true && out.ok === false && out.macRow?.exit === 1 && !!notice && out.beforeHold === true;
    const remeasured = out.started.includes('cut') && out.started.includes('prepare') && out.started.includes('mac-sign-check')
      && out.after.steps.find(s => s.step === 'mac-sign-check')?.exit === 0
      && out.after.productFailures.length === 0 && out.afterHold === false;
    return notification && remeasured
      ? { ok: true }
      : { ok: false, reason: !notification ? 'missing-blocking-receipt-owner-notice' : 'remeasurement-did-not-clear-receipt', diff: JSON.stringify(out) };
  },
}];
