import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanImports } from './boundary-scan.js';
import {
  dispatchRecordPtyOutput,
  dispatchStopPtyRecording,
} from '../capture/pty-recording.js';
import {
  dispatchRecordPtyOutput as runtimeDispatchRecordPtyOutput,
  dispatchStopPtyRecording as runtimeDispatchStopPtyRecording,
} from '../tool-runtime/pty-recording-runtimes.js';
import { stateDirSourceForChild } from '../instance/state-dir-source.js';
import { stateDirSourceForChild as agentStateDirSourceForChild } from '../agent/identity-env.js';
import { __resetRecordingStoreForTest, getRecordingStore } from '../capture/recording-store.js';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const CORE_SEGMENTS = [
  'agent',
  'core-turn', 'execution-loop', 'turn-checkpoint',
  'session', 'session-store', 'session-runtime',
  'llm',
  'skills', 'tool-runtime', 'tool-router',
  'memory', 'memory-triage', 'seat-memory', 'knowledge', 'knowhow',
  'graph-runner', 'graph-unify', 'graph-v2', 'graph-kinds', 'graph-view', 'graph-wizard',
] as const;

const isCoreSpecifier = (spec: string): boolean => {
  if (!spec.startsWith('..')) return false;
  const normalized = spec.replace(/\.(js|ts)$/, '');
  return CORE_SEGMENTS.some((seg) => normalized.includes(`../${seg}/`) || normalized.endsWith(`../${seg}`));
};

test('src/els/server.ts has zero runtime imports into eln core segments (ELS-ELN-BOUNDARY-BASELINE-ZERO)', () => {
  const source = readFileSync(join(REPO_ROOT, 'src', 'els', 'server.ts'), 'utf8');
  const coreHits = scanImports(source)
    .filter((entry) => !entry.typeOnly && isCoreSpecifier(entry.spec))
    .map((entry) => `${entry.kind}:${entry.spec}`);
  expect(coreHits).toEqual([]);
});

test('src/els/server.ts recording operations use static imports — zero runtime requires of capture (ELS-ELN-BOUNDARY-BASELINE-ZERO-2)', () => {
  const source = readFileSync(join(REPO_ROOT, 'src', 'els', 'server.ts'), 'utf8');
  // ELS-ELN-BOUNDARY-BASELINE-ZERO-2: the recording operations (start/stop/dispose)
  // used to lazily `require('../capture/…')` at runtime. They now import the
  // capture dispatchers statically; this ratchet keeps them from coming back.
  const recordingRequires = scanImports(source)
    .filter((entry) => entry.kind === 'require' && entry.spec.includes('../capture/pty-recording'))
    .map((entry) => `${entry.kind}:${entry.spec}`);
  expect(recordingRequires).toEqual([]);
  const recordingStoreRequires = scanImports(source)
    .filter((entry) => entry.kind === 'require' && entry.spec.includes('../capture/recording-store'))
    .map((entry) => `${entry.kind}:${entry.spec}`);
  expect(recordingStoreRequires).toEqual([]);
  // The static capture imports the recording operations rely on must exist.
  expect(source).toContain("from '../capture/pty-recording.js'");
  expect(source).toContain("from '../capture/recording-store.js'");
});

test('capture/pty-recording and instance/state-dir-source preserve exact re-export compatibility', () => {
  expect(runtimeDispatchRecordPtyOutput).toBe(dispatchRecordPtyOutput);
  expect(runtimeDispatchStopPtyRecording).toBe(dispatchStopPtyRecording);
  expect(agentStateDirSourceForChild).toBe(stateDirSourceForChild);
});

test('capture/pty-recording records and stops raw PTY bytes without tool-runtime', () => {
  __resetRecordingStoreForTest();
  const store = getRecordingStore();
  const started = dispatchRecordPtyOutput({ source: { paneId: 'p-test' }, cols: 100, rows: 30 }, store);
  const entry = store.get(started.recordingId);
  expect(entry).toBeDefined();
  entry!.handle.write('hello-boundary-zero\r\n', 'o');
  const stopped = dispatchStopPtyRecording({ recordingId: started.recordingId }, store);
  expect(stopped.status).toBe('stopped');
  expect(stopped.asciicast).toContain('hello-boundary-zero');
  store.forget(started.recordingId);
  expect(store.size()).toBe(0);
});

test('instance/state-dir-source preserves matching parent provenance and rejects mismatched root', () => {
  const derivedRoot = join(REPO_ROOT, '.elanous-test');
  const explicitRoot = join(REPO_ROOT, 'explicit-root');
  expect(stateDirSourceForChild(derivedRoot, { ELANOUS_STATE_DIR: derivedRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' })).toBe('explicit');
  expect(stateDirSourceForChild(derivedRoot, { ELANOUS_STATE_DIR: explicitRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' })).toBe('derived');
  expect(stateDirSourceForChild(explicitRoot, { ELANOUS_STATE_DIR: derivedRoot, ELANOUS_STATE_DIR_SOURCE: 'derived' })).toBe('explicit');
});
