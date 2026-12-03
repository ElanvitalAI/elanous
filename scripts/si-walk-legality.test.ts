import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildDailyLegalityReport,
  checkWalkLegality,
  evaluateRunsDirectoryShadow,
  loadSiPipelineAdjacency,
} from './si-walk-legality.js';

const PIPELINE_PATH = resolve(import.meta.dir, '..', 'graphs', 'units', 'si-pipeline', 'si-pipeline.yaml');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('si-walk-legality shadow checker', () => {
  test('accepts legal walks along declared graphs/units/si-pipeline/si-pipeline.yaml edges', () => {
    const pipeline = loadSiPipelineAdjacency(PIPELINE_PATH);
    expect(pipeline.entryNode).toBe('implement');
    expect(pipeline.terminalNodes.has('merged')).toBe(true);

    const fullReworkWalk = checkWalkLegality(
      'run-legal-1',
      ['implement', 'gate', 'review', 'rework', 'implement', 'gate', 'main-sync', 'regate', 'open-pr', 'merge', 'merged'],
      pipeline,
    );
    expect(fullReworkWalk.legal).toBe(true);
    expect(fullReworkWalk.illegalTransitions).toEqual([]);

    const quickAbortWalk = checkWalkLegality('run-legal-2', ['implement', 'aborted'], pipeline);
    expect(quickAbortWalk.legal).toBe(true);
  });

  test('flags undeclared edges, wrong entry nodes, and post-terminal transitions one line per violation', () => {
    const pipeline = loadSiPipelineAdjacency(PIPELINE_PATH);

    const illegalJump = checkWalkLegality('run-bad-jump', ['implement', 'merge', 'merged'], pipeline);
    expect(illegalJump.legal).toBe(false);
    expect(illegalJump.illegalTransitions).toEqual([
      {
        runId: 'run-bad-jump',
        stepIndex: 1,
        from: 'implement',
        to: 'merge',
        reason: 'undeclared-edge',
      },
    ]);

    const badEntryAndPostTerminal = checkWalkLegality(
      'run-bad-entry',
      ['review', 'open-pr', 'pr-opened', 'merge'],
      pipeline,
    );
    expect(badEntryAndPostTerminal.legal).toBe(false);
    expect(badEntryAndPostTerminal.illegalTransitions.map((t) => t.reason)).toEqual([
      'invalid-entry',
      'transition-after-terminal',
    ]);

    const report = buildDailyLegalityReport([illegalJump, badEntryAndPostTerminal]);
    expect(report.totalRuns).toBe(2);
    expect(report.legalRuns).toBe(0);
    expect(report.illegalRuns).toBe(2);
    expect(report.lines[1]).toBe('ILLEGAL run=run-bad-jump transition=implement->merge step=1 reason=undeclared-edge');
    expect(report.lines[2]).toBe('ILLEGAL run=run-bad-entry transition=START->review step=0 reason=invalid-entry');
    expect(report.lines[3]).toBe(
      'ILLEGAL run=run-bad-entry transition=pr-opened->merge step=3 reason=transition-after-terminal',
    );
  });

  test('scans a runs directory of legacy walk JSON files and produces daily shadow summary', () => {
    const pipeline = loadSiPipelineAdjacency(PIPELINE_PATH);
    const dir = mkdtempSync(join(tmpdir(), 'si-walk-shadow-'));
    tempDirs.push(dir);

    writeFileSync(
      join(dir, 'a-valid.json'),
      JSON.stringify({ runId: 'run-a', path: ['implement', 'gate', 'open-pr', 'pr-opened'] }),
    );
    writeFileSync(
      join(dir, 'b-illegal.json'),
      JSON.stringify({ runId: 'run-b', nodes: [{ nodeId: 'implement' }, { nodeId: 'gate' }, { nodeId: 'merged' }] }),
    );

    const report = evaluateRunsDirectoryShadow(dir, pipeline);
    expect(report.totalRuns).toBe(2);
    expect(report.legalRuns).toBe(1);
    expect(report.illegalRuns).toBe(1);
    expect(report.lines).toEqual([
      'SI-WALK-LEGALITY shadow: total=2 legal=1 illegal=1 violations=1',
      'ILLEGAL run=run-b transition=gate->merged step=2 reason=undeclared-edge',
    ]);
  });
});
