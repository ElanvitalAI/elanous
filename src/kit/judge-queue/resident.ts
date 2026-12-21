import { Worker } from 'node:worker_threads';
import { Database } from 'bun:sqlite';
import { getElanousConfigDirOverride } from '../../elanous-config-dir.js';
import { stateDirSourceForChild } from '../../instance/state-dir-source.js';
import { triggerRegistryPath } from '../../loops/trigger-ledger-read.js';

export function enabled(root: string) {
  const db = new Database(triggerRegistryPath(root), { readonly: true });
  try {
    return !!db.query("SELECT 1 FROM graph_trigger_registry WHERE graph_id='judge-butler' AND stage='live'").get();
  } finally { db.close(); }
}

export function startWorker(root: string, role: 'listen' | 'decide') {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), {
    workerData: { config: getElanousConfigDirOverride(), root, role },
    env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) },
  });
  worker.on('error', e => console.warn('[judge-flow]', e));
  worker.unref();
  return worker;
}
