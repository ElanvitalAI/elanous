import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  doctorContractRev, InvalidDoctorContract, loadDoctorContract, pendingContractItems, readDoctorContractState, runDoctorUpgrade,
  writeDoctorContractState, type DoctorContract,
} from './doctor-contract.js';
import type { OnboardingDeps, OnboardingEnvRow, OnboardingReport } from './doctor-onboarding.js';

const lock = { 'graphs/policies/win-pwsh-runtime.lock.yaml': { version: '7.6.11' } };
const item = (over: Record<string, unknown> = {}) => ({ id: 'pwsh-runtime', platforms: ['win32'], since: '0.4.19', grade: 'auto',
  rev_from: { lock: 'graphs/policies/win-pwsh-runtime.lock.yaml', key: 'version' }, ...over });
const contract = (...items: Record<string, unknown>[]) => loadDoctorContract({ version: 1, items }, { locks: lock });
const probe = { platform: 'win32', env: {}, home: 'C:\\Users\\a', exists: () => false, run: () => null } as unknown as OnboardingDeps;

function world(rows: OnboardingEnvRow[][]) {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-contract-'));
  let n = 0;
  const lines: string[] = [];
  const buildReport = (): OnboardingReport => ({ side: 'native', platform: 'win32', env: rows[Math.min(n++, rows.length - 1)]!, tools: [], todo: 0 });
  return { dir, statePath: join(dir, 'state.json'), lines, builds: () => n, buildReport,
    run: (line: string) => { lines.push(line); return { code: 0, output: 'ran' }; }, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const missing: OnboardingEnvRow = { id: 'pwsh-runtime', status: 'fixable', value: 'missing', fix: 'eln doctor --onboarding --fix --yes', admin: false };
const ok: OnboardingEnvRow = { id: 'pwsh-runtime', status: 'ok', value: 'ok' };

describe('doctor contract (DOCTOR-CONTRACT-REV)', () => {
  test('the shipped contract loads and pwsh-runtime rev comes from the lock file', () => {
    const c = loadDoctorContract();
    const pwsh = c.items.find(i => i.id === 'pwsh-runtime');
    expect(pwsh?.grade).toBe('auto');
    expect(pwsh?.rev).toMatch(/^\d+\.\d+\.\d+$/);
    expect(doctorContractRev(c, 'win32')).toMatch(/^[0-9a-f]{12}$/);
  });

  test('invariants: unique ids · known grade · known lock · known row', () => {
    expect(() => contract(item(), item())).toThrow(InvalidDoctorContract);
    expect(() => contract(item({ grade: 'always' }))).toThrow(/grade/);
    expect(() => contract(item({ rev_from: { lock: 'graphs/policies/other.yaml', key: 'version' } }))).toThrow(/lock/);
    expect(() => loadDoctorContract({ version: 1, items: [item({ id: 'nope' })] }, { locks: lock, toolIds: [] })).toThrow(/row/);
  });

  test('fail closed: unknown keys and non-mapping values are refused (r1 must)', () => {
    expect(() => contract(item({ revFrom: { lock: 'x', key: 'version' } }))).toThrow(/unknown key\(s\): revFrom/);
    expect(() => contract(item({ timeout_ms: 1000 }))).toThrow(/unknown key\(s\): timeout_ms/); // 출처: #47775 r1 must — 운영 값 키(숫자는 표본) 거부 검사
    expect(() => loadDoctorContract({ version: 1, items: [], retries: 3 }, { locks: lock })).toThrow(/unknown key\(s\): retries/); // 출처: #47775 r1 must — 운영 값 키(숫자는 표본) 거부 검사
    expect(() => contract(item({ rev_from: { lock: 'graphs/policies/win-pwsh-runtime.lock.yaml', key: 'version', fallback: '7' } }))).toThrow(/rev_from has unknown/);
    expect(() => contract(item({ rev_from: null }))).toThrow(/rev_from must be a mapping/);
    expect(() => contract(item({ rev_from: 'version' }))).toThrow(/rev_from must be a mapping/);
    expect(() => loadDoctorContract({ version: 1, items: [null] }, { locks: lock })).toThrow(/items\[0\] must be a mapping/);
    expect(() => loadDoctorContract(null)).toThrow(/must be a mapping/);
    expect(() => loadDoctorContract([1])).toThrow(/must be a mapping/);
  });

  test('rev moves with the lock version; other platforms are unaffected', () => {
    const a = contract(item());
    const b = loadDoctorContract({ version: 1, items: [item()] }, { locks: { 'graphs/policies/win-pwsh-runtime.lock.yaml': { version: '7.6.12' } } });
    expect(doctorContractRev(a, 'win32')).not.toBe(doctorContractRev(b, 'win32'));
    expect(doctorContractRev(a, 'darwin')).toBe(doctorContractRev(b, 'darwin'));
    const state = { items: { 'pwsh-runtime': { rev: '7.6.11', status: 'ok' as const, at: 'x', via: 'repaired' as const } }, attempts: {}, shown: {} };
    expect(pendingContractItems(a, 'win32', state)).toEqual([]);
    expect(pendingContractItems(b, 'win32', state).map(i => i.id)).toEqual(['pwsh-runtime']);
  });

  test('pre-contract install → auto repair → pass recorded; second run probes nothing', () => {
    const w = world([[missing], [ok]]);
    const c = contract(item());
    const r = runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport });
    expect(r.fromRev).toBeUndefined();
    expect(r.outcomes).toEqual([{ id: 'pwsh-runtime', rev: '7.6.11', result: 'passed', via: 'repaired' }]);
    expect(r.complete).toBe(true);
    expect(readDoctorContractState(w.statePath).contractRev).toBe(r.contractRev);
    const before = w.builds();
    const again = runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport });
    expect(again.pending).toEqual([]);
    expect(w.builds()).toBe(before);
    expect(w.lines).toHaveLength(1);
    w.done();
  });

  test('failure records an attempt only; the third failure on the same rev raises one card', () => {
    const w = world([[missing]]);
    const c = contract(item());
    const runs = [1, 2, 3, 4].map(() => runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport }));
    const cards = runs.map(r => r.outcomes[0]!.result === 'failed' && r.outcomes[0]!.card);
    expect(cards).toEqual([false, false, true, false]);
    const s = readDoctorContractState(w.statePath);
    expect(s.items['pwsh-runtime']).toBeUndefined();
    expect(s.contractRev).toBeUndefined();
    expect(s.attempts['pwsh-runtime']?.count).toBe(4);
    w.done();
  });

  test('an administrator row or a person step is never run automatically (guided, shown once per rev)', () => {
    for (const row of [{ ...missing, admin: true }, { ...missing, status: 'human' as const, human: 'update Windows' }]) {
      const w = world([[row]]);
      const c: DoctorContract = contract(item());
      const a = runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport });
      const b = runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport });
      expect(w.lines).toEqual([]);
      expect(a.outcomes[0]).toMatchObject({ result: 'guided', demoted: true, firstTime: true, guide: { schema: 'screen-ar-guide@1' } });
      expect(b.outcomes[0]).toMatchObject({ result: 'guided', firstTime: false });
      w.done();
    }
  });

  test('optional items are offered, never run', () => {
    const w = world([[{ ...missing, id: 'wsl' }]]);
    const c = loadDoctorContract({ version: 1, items: [{ id: 'wsl', platforms: ['win32'], since: '0.4.19', grade: 'optional' }] });
    const r = runDoctorUpgrade({ probe, contract: c, run: w.run, statePath: w.statePath, buildReport: w.buildReport });
    expect(r.outcomes[0]).toMatchObject({ id: 'wsl', rev: '0.4.19', result: 'offered', firstTime: true });
    expect(w.lines).toEqual([]);
    w.done();
  });

  test('an unreadable state file reads as no record; writes are whole files', () => {
    const w = world([[ok]]);
    writeDoctorContractState(w.statePath, { items: {}, attempts: {}, shown: {} });
    expect(JSON.parse(readFileSync(w.statePath, 'utf8'))).toEqual({ items: {}, attempts: {}, shown: {} });
    expect(readDoctorContractState(join(w.dir, 'absent.json'))).toEqual({ items: {}, attempts: {}, shown: {} });
    expect(readDoctorContractState(w.statePath, () => '{not json')).toEqual({ items: {}, attempts: {}, shown: {} });
    w.done();
  });
});
