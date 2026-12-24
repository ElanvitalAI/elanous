// DESK-SCENE-INSTALL-PWA (12-06 23:1x · 대표 «초록 확인도 플릿으로»): desktop-world sim scenes on the gate desk's remote checkout
// read infra-error «Cannot find package 'react'» (apps/pwa deps never installed) while the same scene passed 10/10 on a full
// checkout. The sim-scene kind now declares install_pwa in graphs/policies/job-kinds.yaml and execScene passes it to runOnRemote.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJobKinds, remoteInstallPwa } from './index.js';
import { loadJobKinds } from './live.js';

// the shipped pack with the sim-scene install_pwa line swapped — the rest (desk: · other kinds) stays real
const shipped = readFileSync(join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'job-kinds.yaml'), 'utf8');
// (the sim-scene block's line — pregate-light declares its own since PREGATE-INSTALL-PWA)
const LINE = /^(  sim-scene:[^\n]*\n(?:    [^\n]*\n)*?)    install_pwa: true\b[^\n]*$/mu;
const pack = (line: string): string => { expect(shipped).toMatch(LINE); return shipped.replace(LINE, (_m, head: string) => `${head}${line}`); };

test('install_pwa: true → the kind installs apps/pwa deps · absent → false', () => {
  expect(remoteInstallPwa(parseJobKinds(pack('    install_pwa: true')), 'sim-scene')).toBe(true);
  expect(remoteInstallPwa(parseJobKinds(pack('')), 'sim-scene')).toBe(false);
  expect(remoteInstallPwa(parseJobKinds(pack('')), 'no-such-kind')).toBe(false);
});

test('a non-boolean install_pwa is refused (no silent default)', () => {
  expect(() => parseJobKinds(pack('    install_pwa: yes-please'))).toThrow('sim-scene.install_pwa must be true or false');
});

test('the shipped pack: sim-scene installs apps/pwa deps', () => {
  expect(remoteInstallPwa(loadJobKinds(), 'sim-scene')).toBe(true);
});

// PREGATE-INSTALL-PWA (12-07 #43693): changed-tsc widened into apps/pwa read «대상 의존성을 확인하지 못했다» on minim5 and aws2
test('the shipped pack: pregate-light installs apps/pwa deps and execPregateLight hands the flag to runOnRemote', () => {
  expect(remoteInstallPwa(loadJobKinds(), 'pregate-light')).toBe(true);
  const src = readFileSync(join(import.meta.dir, 'live.ts'), 'utf8');
  const start = src.indexOf('function execPregateLight(');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = src.indexOf('\n}\n', start);
  expect(end).toBeGreaterThan(start);
  const body = src.slice(start, end);
  const remoteScript = body.indexOf('gr.remoteScript({');
  const prepareRemote = body.indexOf('gr.prepareRemoteRun({');
  expect(remoteScript).toBeGreaterThanOrEqual(0);
  expect(prepareRemote).toBeGreaterThan(remoteScript);
  expect(body.slice(remoteScript, prepareRemote)).toContain('installPwa: remoteInstallPwa(loadJobKinds(), job.kind)');
  expect(body.slice(prepareRemote)).toContain('installPwa: remoteInstallPwa(loadJobKinds(), job.kind)');
});

test('execScene hands the kind flag to runOnRemote (no literal list in code)', () => {
  const src = readFileSync(join(import.meta.dir, 'live.ts'), 'utf8');
  const body = src.slice(src.indexOf('function execScene('), src.indexOf('function execScene(') + 6000);
  expect(body).toContain('remoteInstallPwa(loadJobKinds(), job.kind)');
  expect(body).toMatch(/runOnRemote\(\{[^}]*installPwa, \.\.\.\(installPackages\.length \? \{ installPackages \} : \{\}\) \}\)/u); // ⊕ E4-SCENE-DESKTOP-DEPS
});
