import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostLayout, hostLayoutHomeDirs } from '../../worker/host-layout.js';
import { classify, detailScript, makerOf, parseDetail, parseHomeLedgerPolicy, parseListing, reportLine } from './index.js';

const source = readFileSync(join(import.meta.dir, '../../../graphs/policies/home-ledger.yaml'), 'utf8');
const policy = parseHomeLedgerPolicy(source);

test('the shipped policy is off and reads our own machines only', () => {
  expect(policy.on).toBe(0);
  expect(policy.classes).toEqual(['local']);
  expect(() => parseHomeLedgerPolicy(source.replace('on: 0', 'on: 2'))).toThrow(/on must be 0 or 1/);
});

test('a listing that was cut is no listing', () => {
  expect(parseListing('E\ta\tDirectory\t1798000000\t1798000000\t64\n')).toBeNull();
  const whole = parseListing('E\ta\tDirectory\t1798000000\t1798000100\t64\nE\tnotes.txt\tregular file\t0\t1798000100\t12\nnoise\nEND\n');
  expect(whole).toEqual([
    { name: 'a', kind: 'dir', bornAt: '2026-12-23T04:26:40.000Z', changedAt: '2026-12-23T04:28:20.000Z', bytes: null },
    { name: 'notes.txt', kind: 'file', bornAt: null, changedAt: '2026-12-23T04:28:20.000Z', bytes: 12 },
  ]);
});

test('names are classed by the host layout first, then the person, then other tools', () => {
  const allowed = new Set(hostLayoutHomeDirs(loadHostLayout()));
  expect(classify('elanous', policy, allowed)).toBe('inside');
  expect(classify('.claude', policy, allowed)).toBe('inside');
  expect(classify('Documents', policy, allowed)).toBe('person');
  expect(classify('.zcompdump-host-5.9', policy, allowed)).toBe('vendor');
  expect(classify('.claude.json', policy, allowed)).toBe('vendor');
  expect(classify('op-guest2', policy, allowed)).toBe('ours');
  expect(classify('mb-check', policy, allowed)).toBe('ours');
  expect(classify('.codex-third', policy, allowed)).toBe('ours');
});

test('the maker comes from the name when no process is seen, and is unknown when neither says', () => {
  expect(makerOf('op-guest2', policy, null)).toMatchObject({ maker: 'OP', evidence: 'name-rule' });
  expect(makerOf('land-54773-hand19-sim', policy, null)).toMatchObject({ maker: 'HAND-19', evidence: 'name-rule' });
  expect(makerOf('prelandcheck', policy, null)).toMatchObject({ maker: null, evidence: 'unknown' });
});

test('a process inside names the owner folder of the process that started it', () => {
  const detail = parseDetail(['HOME /home/u', 'P 10 1 zsh', 'P 11 10 /usr/bin/python3', 'L p10', 'L n/home/u/elanous/work/OP/one-root', 'L p11', 'L n/home/u/prelandcheck', 'L p12', 'L n/var/empty', 'END'].join('\n'));
  expect(detail?.cwds.get(11)).toBe('prelandcheck');
  expect(makerOf('prelandcheck', policy, detail)).toEqual({ maker: 'OP', evidence: 'process-owner', evidenceLine: 'python3 (pid 11) works inside, started by zsh (pid 10) under elanous/work/OP' });
  expect(parseDetail('HOME /home/u\nP 1 0 init\n')).toBeNull();
});

test('the second question carries only names that are safe inside quotes', () => {
  const script = detailScript(['fine-name', "bad'name", '$(x)']);
  expect(script).toContain("'fine-name/.git'");
  expect(script).not.toContain('bad');
  expect(script).not.toContain('$(x)');
});

test('the hourly line gives one pair per machine and names a machine that was not read', () => {
  expect(reportLine({ a: { read: true, oursOutside: 144, new24h: 3 }, b: { read: false, why: 'no answer' } }))
    .toBe('Ours outside the root / new in the last 24 h — a 144 / 3 · b not read (no answer)');
});
