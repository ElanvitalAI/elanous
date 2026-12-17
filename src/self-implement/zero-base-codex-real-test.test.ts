import { describe, expect, test } from 'bun:test';
import { validateRealRunReceipt } from './zero-base-codex-real-test';

const recordedDuration = 2;
const run = (os: string, machine: string) => ({
  os,
  machine,
  cleanProvenance: 'freshly reset machine, evidence/reset.log',
  account: { purpose: 'test', membership: 'ordinary' },
  installation: { version: '0.4.14', sha: 'a'.repeat(40) },
  recording: 'evidence/recording.mp4',
  stages: ['install', 'codex-login', 'first-task', 'elan-operation'].map(name => ({
    name,
    completed: true,
    minutes: recordedDuration,
    clicks: 3,
    commands: [{ command: 'run', exitCode: 0 }],
  })),
  defects: [{ id: 'BUG-1', link: 'evidence/bug-1', blocking: false, resolved: false }],
});
const receipt = () => ({ source: 'real', runs: [run('mac', 'MacBook'), run('windows', 'ELN-BARE-W11')] });
describe('real run receipt', () => {
  test('accepts complete real evidence', () => expect(validateRealRunReceipt(receipt())).toEqual([]));
  test('rejects incomplete or synthetic evidence', () => {
    const changes: Array<(r: any) => void> = [
      r => { r.source = 'synthetic'; }, r => { r.runs[0].cleanProvenance = ''; },
      r => { r.runs[1].machine = 'other'; }, r => { r.runs[0].account.purpose = 'representative'; },
      r => { r.runs[0].account.membership = 'admin'; }, r => { r.runs[0].installation.sha = ''; },
      r => { r.runs[0].installation.version = ''; }, r => { r.runs[0].stages[0].commands[0].exitCode = 1; },
      r => { r.runs[0].stages.reverse(); }, r => { r.runs[0].stages[0].completed = false; },
      r => { delete r.runs[0].stages[0].minutes; }, r => { delete r.runs[0].stages[0].clicks; },
      r => { r.runs[0].recording = ''; }, r => { r.runs[0].defects[0].link = ''; },
      r => { r.runs[0].defects[0].blocking = true; }, r => { r.runs.pop(); },
      r => { r.runs[0].stages[0].commands = []; },
    ];
    for (const change of changes) {
      const candidate = receipt();
      change(candidate);
      expect(validateRealRunReceipt(candidate)).not.toEqual([]);
    }
  });
  test('rejects a missing slot even when the stage count is correct', () => {
    const candidate = receipt();
    delete candidate.runs[0]!.stages[1];
    expect(validateRealRunReceipt(candidate)).toEqual(['mac: stage codex-login incomplete']);
  });
  test('malformed input fails closed', () => {
    expect(validateRealRunReceipt(null)).toEqual(['real receipt with runs required']);
    expect(validateRealRunReceipt({})).toEqual(['real receipt with runs required']);
    expect(validateRealRunReceipt({ source: 'real', runs: [null] })).toEqual([
      'mac: missing run',
      'windows: missing run',
      'unknown run',
    ]);
  });
});
