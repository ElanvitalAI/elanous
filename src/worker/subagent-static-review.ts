import type { AgentSpawnOpts } from '../agent/types.js';

/** CAPSULE-SNAPSHOT-POOL owns materialization, cross-process single-flight and leases.
 * This consumer never builds a second pool. No binding means no L1 execution. */
export interface ReviewSnapshotPool {
  acquire(targetSha: string): Promise<ReviewSnapshotLease>;
}
export interface ReviewSnapshotLease {
  readonly targetSha: string;
  readonly readOnly: true;
  readonly sharedHit: boolean | null;
  /** Implementations must pin both operations to targetSha; no caller git argv. */
  readGit(operation: 'tree' | 'show', path?: string): Promise<string>;
  release(): Promise<void>;
}
export const GITHUB_CREDENTIAL_ENV_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GIT_ASKPASS',
  'GH_CONFIG_DIR',
] as const;

export function stripGitHubCredentials(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = {};
  const blocked = new Set<string>(GITHUB_CREDENTIAL_ENV_KEYS);
  for (const [k, v] of Object.entries(env)) {
    if (!blocked.has(k)) clean[k] = v;
  }
  return clean;
}

export interface StaticReviewRequest {
  verb: 'verify' | 'review';
  targetSha: string;
  pr?: number;
  authorMaker?: string;
  reviewerMaker?: string;
}
export interface StaticReviewScope {
  tools: NonNullable<AgentSpawnOpts['tools']>;
  dispatchTool: NonNullable<AgentSpawnOpts['dispatchTool']>;
  finish(ok: boolean, text: string): { ok: boolean; text: string };
  release(): Promise<void>;
}

export async function prepareStaticReview(
  request: StaticReviewRequest, pool: ReviewSnapshotPool | undefined,
  record: (row: Record<string, unknown>) => void,
): Promise<StaticReviewScope> {
  if (!request || !['verify', 'review'].includes(request.verb)
    || typeof request.targetSha !== 'string' || !/^[a-f0-9]{40}$/.test(request.targetSha)) {
    throw new Error('L1 requires a static verify/review verb and full target SHA');
  }
  if (request.authorMaker && request.reviewerMaker
    && request.authorMaker.trim().toLowerCase() === request.reviewerMaker.trim().toLowerCase()) {
    throw new Error('L1 static review requires a reviewer maker different from authorMaker');
  }
  if (!pool) throw new Error('blocked=needs CAPSULE-SNAPSHOT-POOL');
  const lease = await pool.acquire(request.targetSha);
  if (lease.targetSha !== request.targetSha || lease.readOnly !== true) {
    await lease.release();
    throw new Error('L1 snapshot identity or read-only contract mismatch');
  }
  record({ event: 'snapshot.acquired', targetSha: request.targetSha, sharedHit: lease.sharedHit, isolation: 'L1' });
  let released = false;
  let reads = 0;
  let refused = false;
  return {
    tools: [{ name: 'SnapshotRead', description: 'Read the pinned snapshot: tree lists files; show reads a file. No writes or shell. Return JSON {"verdict":"pass"|"fail","findings":[string]} after review.',
      parameters: { type: 'object', properties: { operation: { enum: ['tree', 'show'] }, path: { type: 'string' } }, required: ['operation'], additionalProperties: false } }],
    async dispatchTool(name, args) {
      const path = args.path;
      if (released || name !== 'SnapshotRead' || typeof args.operation !== 'string' || !['tree', 'show'].includes(args.operation)
        || Object.keys(args).some((key) => !['operation', 'path'].includes(key))
        || (args.operation === 'tree' && path !== undefined)
        || (args.operation === 'show' && (typeof path !== 'string' || !path
          || path.startsWith('/') || path.includes('\\') || path.includes('\0')
          || path.split('/').some((part) => part === '..' || part === '.' || !part)))) {
        refused = true;
        record({ event: 'snapshot.refused', code: 'EACCES', isolation: 'L1' });
        throw Object.assign(new Error('EACCES: L1 permits only pinned snapshot reads'), { code: 'EACCES' });
      }
      try {
        const output = await lease.readGit(args.operation as 'tree' | 'show', path as string | undefined);
        reads += 1;
        return output;
      } catch (error) {
        refused = true;
        record({ event: 'snapshot.read_failed', isolation: 'L1' });
        throw error;
      }
    },
    finish(ok, text) {
      let result: { verdict?: unknown; findings?: unknown; coreFindings?: unknown; rationale?: unknown } = {};
      try { result = JSON.parse(text); } catch { /* Missing verdict is not a passing review. */ }
      const valid = reads > 0 && !refused && result && ['pass', 'fail'].includes(String(result.verdict))
        && Array.isArray(result.findings) && result.findings.every((finding) => typeof finding === 'string')
        && (result.verdict !== 'pass' || result.findings.length === 0);
      const coreFindings = result && Array.isArray(result.coreFindings) && result.coreFindings.every((f) => typeof f === 'string')
        ? result.coreFindings : undefined;
      const rationale = result && typeof result.rationale === 'string' && result.rationale.trim()
        ? result.rationale.trim() : undefined;
      const receipt = {
        event: 'review.receipt',
        verb: request.verb,
        targetSha: request.targetSha,
        ...(request.pr !== undefined ? { pr: request.pr } : {}),
        ...(request.reviewerMaker ? { reviewerMaker: request.reviewerMaker } : {}),
        isolation: 'L1',
        sharedHit: lease.sharedHit,
        reviewed: Boolean(ok && valid),
        verdict: ok && valid ? result.verdict : 'incomplete',
        findings: valid ? result.findings : [],
        ...(coreFindings !== undefined ? { coreFindings } : {}),
        ...(rationale !== undefined ? { rationale } : {}),
      };
      record(receipt);
      return { ok: ok && Boolean(valid) && result.verdict === 'pass', text: JSON.stringify(receipt) };
    },
    async release() { if (!released) { released = true; await lease.release(); } },
  };
}

export function staticReviewAgentOptions(base: Omit<AgentSpawnOpts, 'prompt' | 'label'> & { prompt?: string; env?: Record<string, string | undefined> }, scope: StaticReviewScope) {
  const { env, ...rest } = base;
  return {
    ...rest,
    ...(env ? { env: stripGitHubCredentials(env) } : {}),
    cwd: undefined,
    tools: scope.tools,
    dispatchTool: scope.dispatchTool,
    onUnlistedTool: (name: string, args: Record<string, unknown>) => scope.dispatchTool(name, args),
    definition: { ...base.definition, tools: ['SnapshotRead'], disallowedTools: [], permissionMode: 'read-only' as const },
  };
}
