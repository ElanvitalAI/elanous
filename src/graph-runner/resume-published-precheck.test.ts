import { expect, test } from 'bun:test';
import { classifyExternalResumeEvent } from './resume-precheck.js';
import type { GraphEvent } from './graph-events.js';

test('only the same release run’s own published announcement is internal', () => {
  const event: GraphEvent = {
    graphId: 'release-loop', runId: 'run-123', eventId: 'event-1', sequence: 1,
    emittedAt: '2026-01-01T00:00:00.000Z', type: 'release.published',
    source: { kind: 'node', nodeId: 'release-published-event' }, data: { releaseRunId: 'run-123' },
  };
  expect(classifyExternalResumeEvent(event)).toMatchObject({ blocking: false, internal: true });
  for (const different of [
    { ...event, data: { releaseRunId: 'another-run' } },
    { ...event, data: {} },
    { ...event, source: { kind: 'node' as const, nodeId: '' } },
    { ...event, source: { kind: 'runner' as const } },
    { ...event, data: { releaseRunId: 'run-123', externalPublish: true } },
    { ...event, data: { releaseRunId: 'run-123', impact: 'external-publish' } },
  ]) expect(classifyExternalResumeEvent(different)).toMatchObject({ blocking: true, kind: 'external-publish-impact' });
  for (const data of [
    { releaseRunId: 'run-123', cancelled: true },
    { releaseRunId: 'run-123', revoked: true },
    { releaseRunId: 'run-123', destructive: true },
    { releaseRunId: 'run-123', boardDrift: true },
    { releaseRunId: 'run-123', changesAllowedScope: true },
  ]) expect(classifyExternalResumeEvent({ ...event, data }).blocking).toBe(true);
});
