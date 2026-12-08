export interface RemoteBatchRunRecord {
  runId: string;
  originHost: string;
  executionHost: string;
}

/** Create the identity portion of a cross-host batch run record. */
export function createRemoteBatchRunRecord(record: RemoteBatchRunRecord): RemoteBatchRunRecord {
  const { runId, originHost, executionHost } = record;
  if (!runId.trim() || !originHost.trim() || !executionHost.trim()) {
    throw new Error('runId, originHost and executionHost must be non-empty');
  }
  if (originHost.trim().toLowerCase() === executionHost.trim().toLowerCase()) {
    throw new Error('originHost and executionHost must be distinct');
  }
  return { runId, originHost, executionHost };
}
