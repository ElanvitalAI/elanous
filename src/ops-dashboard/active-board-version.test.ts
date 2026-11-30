// WORK-PULL-RELEASE-VERSION (11-27 12:20): main stayed 0.3.37-dev.0 after the 0.3.37 release while release.graph.version
// was 0.3.38 — `eln work next` read the published 0.3.37 board («일감 0»). The board readers take release.graph.version
// first and fall back to the package's checklist version. Literals only; real temp config dir for the disk read.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { activeBoardVersion, rawBoardVersion } from './current-version.js';
import { liveCutEvidence } from '../release-loop/working-version.js';

const dir = mkdtempSync(join(tmpdir(), 'active-board-version-'));
afterAll(() => { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); });

describe('activeBoardVersion — the board «current» readers follow the release in play', () => {
  test('config 0.3.38 + package dev 0.3.37 → 0.3.38', () => {
    expect(activeBoardVersion(() => '0.3.38', () => '0.3.37')).toBe('0.3.38');
  });
  test('no graph target → package fallback 0.3.37', () => {
    expect(activeBoardVersion(() => null, () => '0.3.37')).toBe('0.3.37');
  });
  test('graph read throws → package fallback, never a throw', () => {
    expect(activeBoardVersion(() => { throw new Error('EACCES'); }, () => '0.3.37')).toBe('0.3.37');
  });
  test('default reader: config.json release.graph.version 0.3.38 on disk wins over the package fallback 0.3.37', () => {
    setElanousConfigDir(dir, 'programmatic');
    writeFileSync(join(dir, 'config.json'), `${JSON.stringify({ release: { graph: { mode: 'live', version: '0.3.38' } } })}\n`);
    expect(activeBoardVersion(undefined, () => '0.3.37')).toBe('0.3.38');
    writeFileSync(join(dir, 'config.json'), `${JSON.stringify({ release: { graph: { mode: 'live' } } })}\n`);
    expect(activeBoardVersion(undefined, () => '0.3.37')).toBe('0.3.37');
  });
});

// CUT-NEXT-BOARD (대표 11-30 06:3x «컷이 되자마자 다음 판 일»): the default readers follow the working version — the next scheduled
// board once the board's cut is done — and a resolver failure falls back to the raw board.
describe('activeBoardVersion — cut done → the next scheduled board', () => {
  test('the working walk answers (0.3.40 cut → 0.4.1) · raw stays 0.3.40 · a throwing walk → the raw board', () => {
    expect(activeBoardVersion(() => '0.3.40', () => '0.3.40', (b) => (b === '0.3.40' ? '0.4.1' : b))).toBe('0.4.1');
    expect(rawBoardVersion(() => '0.3.40', () => '0.3.39')).toBe('0.3.40');
    expect(activeBoardVersion(() => '0.3.40', () => '0.3.40', () => { throw new Error('sqlite busy'); })).toBe('0.3.40');
  });
  test('cut evidence: cut.sha (a hand cut) and the graph cut step count · a rehearsal run does not', () => {
    const r = mkdtempSync(join(tmpdir(), 'cut-evidence-'));
    try {
      expect(liveCutEvidence('0.3.40', { roots: [r], repo: null })).toBe(null);
      mkdirSync(join(r, 'release-graph', '0.3.40'), { recursive: true });
      writeFileSync(join(r, 'release-graph', '0.3.40', 'state.json'), JSON.stringify({ kind: 'rehearsal', steps: { cut: { status: 'done' } } }));
      expect(liveCutEvidence('0.3.40', { roots: [r], repo: null })).toBe(null);
      writeFileSync(join(r, 'release-graph', '0.3.40', 'state.json'), JSON.stringify({ steps: { cut: { status: 'done' } } }));
      expect(liveCutEvidence('0.3.40', { roots: [r], repo: null })).toBe('graph-cut');
      mkdirSync(join(r, 'release', '0.3.40'), { recursive: true });
      writeFileSync(join(r, 'release', '0.3.40', 'cut.sha'), '692c858\n');
      expect(liveCutEvidence('0.3.40', { roots: [r], repo: null })).toBe('cut.sha');
    } finally { rmSync(r, { recursive: true, force: true }); }
  });
});
