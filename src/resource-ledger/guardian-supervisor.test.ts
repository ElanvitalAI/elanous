import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import {
  GUARDIAN_SUPERVISOR_GRAPH_PATH,
  GUARDIAN_SUPERVISOR_V1_CONTRACT,
  runGuardianSupervisor,
} from './guardian-supervisor.js';

describe('GUARDIAN-SUPERVISOR (graphs/supervisors/guardian.yaml · supervisor/v1)', () => {
  test('graphs/supervisors/guardian.yaml parses cleanly and declares supervisor/v1 contract', () => {
    const raw = readFileSync(GUARDIAN_SUPERVISOR_GRAPH_PATH, 'utf8');
    const parsed = parseGraphTemplateYaml(raw, GUARDIAN_SUPERVISOR_GRAPH_PATH);
    expect(parsed.errors).toEqual([]);
    expect(parsed.template).toBeDefined();
    if (!parsed.template) return;

    expect(parsed.template.graphId).toBe('guardian-supervisor');
    expect(parsed.template.entryNode).toBe('observe');
    expect(parsed.template.terminalNodes).toEqual(['done', 'failed']);
    expect(parsed.template.supervisors).toEqual([
      { ref: 'loop:guardian@1', role: 'primary', scope: 'run', authority: ['repair', 'hitl'], requires: [] },
    ]);
    expect(parsed.template.loop?.trigger?.events).toEqual([
      'resource.lease.expired',
      'resource.pty.orphaned',
      'resource.vm.idle',
    ]);

    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.apiVersion).toBe('elanous.dev/supervisor/v1');
    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.kind).toBe('supervisor');
    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.ref).toBe('loop:guardian@1');
    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.supervises).toContain('lease-reaper');
    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.supervises).toContain('pty-reaper');
    expect(GUARDIAN_SUPERVISOR_V1_CONTRACT.memory.provenance).toBe('required');
  });

  test('short-circuits observe -> done when there are no reaper findings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-sup-clean-'));
    try {
      let reapCalled = false;
      const result = await runGuardianSupervisor({
        runId: 'guardian-clean-1',
        stateRoot: root,
        observe: () => [],
        reap: () => {
          reapCalled = true;
          return { reapedIds: [], skippedIds: [], reportOnlyIds: [] };
        },
      });
      expect(result.ok).toBe(true);
      expect(result.path).toEqual(['observe', 'done']);
      expect(reapCalled).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('routes findings through observe -> reap -> report -> done separating reapable and report-only items', async () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-sup-reap-'));
    try {
      const reported: Array<{ reapedIds: readonly string[]; reportOnlyIds: readonly string[]; totalFindings: number }> = [];
      const result = await runGuardianSupervisor({
        runId: 'guardian-reap-1',
        stateRoot: root,
        observe: () => [
          { kind: 'expired-lease', id: 'lease-1', host: 'host-a', action: 'reap' },
          { kind: 'dead-pty', id: 'pty-9', host: 'host-b', action: 'reap' },
          { kind: 'release-reservation', id: 'res-1', host: 'host-a', action: 'report-only' },
        ],
        reap: (reapable) => ({
          reapedIds: reapable.map((f) => f.id),
          skippedIds: [],
          reportOnlyIds: [],
        }),
        report: (summary) => { reported.push(summary); },
      });

      expect(result.ok).toBe(true);
      expect(result.path).toEqual(['observe', 'reap', 'report', 'done']);
      expect(result.totalFindings).toBe(3);
      expect(result.reapedIds).toEqual(['lease-1', 'pty-9']);
      expect(result.reportOnlyIds).toEqual(['res-1']);
      expect(reported).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('routes observer failure cleanly to failed terminal node', async () => {
    const root = mkdtempSync(join(tmpdir(), 'guardian-sup-fail-'));
    try {
      const result = await runGuardianSupervisor({
        runId: 'guardian-fail-1',
        stateRoot: root,
        observe: () => { throw new Error('ledger unreachable'); },
        reap: () => ({ reapedIds: [], skippedIds: [], reportOnlyIds: [] }),
      });
      expect(result.ok).toBe(false);
      expect(result.path).toEqual(['observe', 'failed']);
      expect(result.error).toContain('ledger unreachable');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
