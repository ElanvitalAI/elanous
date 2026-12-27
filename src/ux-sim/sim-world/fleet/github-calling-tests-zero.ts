import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GITHUB-CALLING-TESTS-ZERO',
  title: 'Repair event and TDD ledger tests run offline',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, [
      'test', 'src/steward/ta-repair-event-collect.test.ts',
      '-t', 'separate worker crosses the real relay and real tasks rejudge CLI to consume one repair',
    ], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const output = `${result.stdout}\n${result.stderr}`;
    ctx.recorder.event('repair-event-offline-test', { status: result.status, output: output.slice(-2000) });
    if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) {
      return simWorldFailure('repair event offline test failed', output.slice(-2000));
    }
    const ledger = spawnSync(process.execPath, [
      'test', 'src/self-implement/orchestrator-tdd-warning.test.ts',
    ], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const ledgerOutput = `${ledger.stdout}\n${ledger.stderr}`;
    ctx.recorder.event('tdd-ledger-offline-test', { status: ledger.status, output: ledgerOutput.slice(-2000) });
    if (ledger.status !== 0 || !ledgerOutput.includes('1 pass') || !ledgerOutput.includes('0 fail')) {
      return simWorldFailure('TDD ledger offline test failed', ledgerOutput.slice(-2000));
    }
    const findings = spawnSync(process.execPath, [
      'test', 'src/self-implement/prior-draft-findings.test.ts',
    ], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const findingsOutput = `${findings.stdout}\n${findings.stderr}`;
    ctx.recorder.event('prior-draft-offline-test', { status: findings.status, output: findingsOutput.slice(-2000) });
    if (findings.status !== 0 || !findingsOutput.includes('14 pass') || !findingsOutput.includes('0 fail')) {
      return simWorldFailure('prior draft offline test failed', findingsOutput.slice(-2000));
    }
    const goodhart = spawnSync(process.execPath, [
      'test', 'src/task-orchestrator/surfaces/pod-failure-reason.goodhart.test.ts',
    ], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const goodhartOutput = `${goodhart.stdout}\n${goodhart.stderr}`;
    ctx.recorder.event('preflight-ledger-offline-test', { status: goodhart.status, output: goodhartOutput.slice(-2000) });
    if (goodhart.status !== 0 || !goodhartOutput.includes('1 pass') || !goodhartOutput.includes('0 fail')) {
      return simWorldFailure('preflight ledger offline test failed', goodhartOutput.slice(-2000));
    }
    const notifications = spawnSync(process.execPath, [
      'test', 'src/task-agent/failure-notify.test.ts',
    ], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const notificationOutput = `${notifications.stdout}\n${notifications.stderr}`;
    ctx.recorder.event('failure-notify-offline-test', { status: notifications.status, output: notificationOutput.slice(-2000) });
    if (notifications.status !== 0 || !notificationOutput.includes('16 pass') || !notificationOutput.includes('0 fail')) {
      return simWorldFailure('failure notification offline test failed', notificationOutput.slice(-2000));
    }
    return { ok: true };
  },
}];
