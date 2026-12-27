// The walk over `graph-runs/` in its own thread (graph-approvals-store.ts starts it). One question, one answer.
import { parentPort, workerData } from 'node:worker_threads';
import { createApprovalScanner } from './graph-approvals-scan.js';

const scanner = createApprovalScanner((workerData as { root: string }).root);
parentPort!.on('message', () => {
  scanner.scan().then((scan) => parentPort!.postMessage({ scan }), (error: unknown) => parentPort!.postMessage({ error: String((error as Error)?.message ?? error) }));
});
