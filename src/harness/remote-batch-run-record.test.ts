import { expect, test } from 'bun:test';
import { createRemoteBatchRunRecord } from './remote-batch-run-record.js';

test('records the run ID and distinct originating and remote execution hosts', () => {
  expect(createRemoteBatchRunRecord({ runId: 'batch-42', originHost: 'origin', executionHost: 'remote' })).toEqual({
    runId: 'batch-42', originHost: 'origin', executionHost: 'remote',
  });
});

test('rejects the same host even with different case or surrounding whitespace', () => {
  expect(() => createRemoteBatchRunRecord({ runId: 'batch-42', originHost: 'origin', executionHost: ' Origin ' }))
    .toThrow('originHost and executionHost must be distinct');
});

test('rejects missing identity values', () => {
  for (const field of ['runId', 'originHost', 'executionHost'] as const) {
    expect(() => createRemoteBatchRunRecord({ runId: 'batch-42', originHost: 'origin', executionHost: 'remote', [field]: '  ' }))
      .toThrow('runId, originHost and executionHost must be non-empty');
  }
});
