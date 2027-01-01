import { readBuildLog, type BuildLog } from '../../app-run/build-log.js';

export function handleBuildLogRead(input: { root: string; appId: string; versionId: string }):
  { status: 200; body: { log: BuildLog } } | { status: 404; body: { error: string } } {
  const log = readBuildLog(input.root, input.appId, input.versionId);
  return log ? { status: 200, body: { log } } : { status: 404, body: { error: 'build-log-not-found' } };
}
