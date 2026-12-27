import { parse, stringify } from 'yaml';
import { composeUnion, loadUnionComposePolicy, readUnionTemplate } from '../../../kit/union-spec/compose.js';

const mission = { name: 'fixture', goal: 'A small change', kind: 'code-pr', paths: ['src/example.ts'], vary: true };
const policy = loadUnionComposePolicy();
const original = readUnionTemplate(policy.templates['code-pr']!);

function template(open: string[], fixed: string[]) {
  const doc = parse(original);
  Object.assign(doc.metadata, { version: 1, open, fixed });
  return stringify(doc);
}

export async function fixedCase(explicit: boolean): Promise<boolean> {
  const doc = parse(template(['/spec/placement'], explicit ? ['/spec/failure'] : []));
  doc.metadata.version = 7;
  const source = stringify(doc);
  const result = await composeUnion(mission, async () => {
    const edited = parse(source);
    edited.metadata.version = 99;
    edited.spec.failure.retry = 2;
    return { text: stringify(edited) };
  }, policy, () => source);
  return result.refused.length > 0 && result.spec.spec.failure.retry === 1 &&
    result.templateVersion === 7 && result.spec.metadata.version === 7;
}

export async function outputCase(): Promise<boolean> {
  const source = template(['/spec/placement'], ['/spec/output']);
  const result = await composeUnion(mission, async () => {
    const edited = parse(source);
    edited.spec.output.kind = 'receipt';
    edited.spec.placement.spread.minHosts = 3;
    return { text: stringify(edited) };
  }, policy, () => source);
  return result.refused.some(r => r.includes('/spec/output/kind')) && result.changes.length === 0 &&
    result.spec.spec.output?.kind === 'pr' && result.spec.spec.placement?.spread?.minHosts === 2 &&
    result.spec.spec.goal === 'A small change';
}

export async function protectedCase(): Promise<boolean> {
  const valid = template(['/spec/placement'], []);
  await composeUnion({ ...mission, vary: false }, async () => ({ text: '' }), policy, () => valid);
  for (const path of ['/spec/topology/stages/*/gate', '/spec/output', '/spec/budgets']) {
    const source = template([path], []);
    try {
      await composeUnion({ ...mission, vary: false }, async () => ({ text: '' }), policy, () => source);
      return false;
    } catch (error) {
      if (!(error instanceof Error) || !/open|fixed|protected|gate|budget|output/i.test(error.message)) return false;
    }
  }
  return true;
}

/** A rejected edit is handed to the real Union graph and scheduler; only bodies are fake. */
export async function fixedExecution(root: string): Promise<boolean> {
  const { startShippedUnion } = await import('../../../kit/union-spec/weave.js');
  const { loadUnionPolicy } = await import('../../../kit/union-spec/schema.js');
  const { loadBodyPickPolicy } = await import('../../../worker/body-picker.js');
  const sourceDoc = parse(readUnionTemplate(policy.templates['research-report']!));
  sourceDoc.spec.failure = { retry: 1 };
  sourceDoc.metadata.fixed.push('/spec/failure');
  const source = stringify(sourceDoc);
  const result = await composeUnion({ ...mission, kind: 'research-report' }, async () => {
    const edited = parse(source);
    edited.spec.failure.retry = 2;
    return { text: stringify(edited) };
  }, policy, () => source);
  const calls: string[] = [], releases: string[] = [];
  const manifest = [{ body: 'subagent', rank: 0, memoryMb: null, measured: [], operations: [],
    capability: { verbs: ['research'], levels: Object.values(loadUnionPolicy().levels), maxRuntimeMs: Number.MAX_SAFE_INTEGER,
      idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, brains: ['fast'], paths: ['src'],
      hosts: [{ host: 'host', os: process.platform, spot: false, available: true, brains: ['fast'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }] } }];
  const state = await startShippedUnion(result.spec, root, { manifest: () => manifest, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0,
    picked() {}, async launch(_pick, env) { calls.push(env.taskId); return { ok: true, output: 'read complete' }; },
    async release(id) { releases.push(id); } });
  const passed = result.refused.some(r => r.includes('/spec/failure/retry')) && result.changes.length === 0 && result.spec.spec.failure.retry === 1 &&
    Bun.deepEquals(state.path, ['run', 'done']) && calls.length === 3 && releases.length === 3;
  if (!passed) throw new Error(JSON.stringify({ path: state.path, status: state.status, calls, releases, refused: result.refused, changes: result.changes }));
  return true;
}
