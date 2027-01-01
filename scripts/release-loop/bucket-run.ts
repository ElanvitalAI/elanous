// How the release steps speak with the update bucket through gcloud: one place for its answers and for who asks.
import { spawnSync } from 'node:child_process';
import { changedEnv } from './node-verdict.js';

/** gcloud says that the object is not there. Its words differ by command and version; anything else means «could not read». */
export const notInBucket = (stderr: string | null | undefined): boolean => /not found|No URLs matched|matched no objects|\b404\b/i.test(stderr ?? '');

/** The lock of a publish is written as the uploading account: `input` is the body gcloud reads from stdin, `env` holds the folder of that account's login. */
export function bucketRun(who: { readonly args: readonly string[]; readonly env?: Record<string, string | undefined> }) {
  return (args: string[], input?: string): string => {
    const result = spawnSync('gcloud', [...args.slice(0, 2), ...who.args, ...args.slice(2)],
      { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, ...(who.env ? { env: changedEnv(who.env) } : {}) });
    if (result.status !== 0) throw new Error((result.stderr ?? '').trim() || String(result.error ?? `gcloud exited with status ${result.status}`));
    return result.stdout;
  };
}
