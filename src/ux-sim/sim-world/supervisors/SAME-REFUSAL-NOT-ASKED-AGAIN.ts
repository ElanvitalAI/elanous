// SAME-REFUSAL-NOT-ASKED-AGAIN — the shipped retry entry point asks once for decided refusals and retries only transient failures.
import { fetchApiWithRetry, ApiHttpError } from '../../../session-runtime/retry-api.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const URL = 'https://retry.sim/v1/chat/completions';

type Fixture =
  | { readonly kind: 'response'; readonly status: number; readonly body: string; readonly headers?: Record<string, string> }
  | { readonly kind: 'error'; readonly error: Error };

type Measurement = {
  readonly label: string;
  readonly calls: number;
  readonly status: number | null;
  readonly errorStatus: number | null;
  readonly delayMs: number | null;
};

async function measure(
  label: string,
  fixtures: readonly Fixture[],
  ctx: SimWorldScenarioContext,
): Promise<Measurement> {
  let next = 0;
  let calls = 0;
  const at: number[] = [];
  const device = createFakeFetchDevice([{
    url: URL,
    method: 'POST',
    response: () => {
      calls += 1;
      at.push(performance.now());
      const fixture = fixtures[next++];
      if (!fixture) throw new Error(`${label}: fixture queue exhausted`);
      if (fixture.kind === 'error') throw fixture.error;
      return new Response(fixture.body, { status: fixture.status, headers: fixture.headers });
    },
  }]);

  let status: number | null = null;
  let errorStatus: number | null = null;
  try {
    const response = await fetchApiWithRetry(URL, { method: 'POST', body: JSON.stringify({ prompt: 'hello' }) }, {
      provider: 'sim-test',
      errorPrefix: 'SimKit retry fixture',
      maxAttempts: 2,
    });
    status = response.status;
  } catch (error) {
    errorStatus = error instanceof ApiHttpError ? error.status : null;
  } finally {
    device.restore();
  }

  ctx.recorder.event('retry.measurement', { label, calls, status, errorStatus, delayMs: at.length > 1 ? at[1]! - at[0]! : null });
  return { label, calls, status, errorStatus, delayMs: at.length > 1 ? at[1]! - at[0]! : null };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const decidedRefusals: ReadonlyArray<readonly [string, number]> = [
    ['inaccessible-code', 404],
    ['permission-denial', 403],
    ['exhausted-usage', 402],
    ['ended-session', 410],
    ['unauthorized-401', 401],
    ['method-refusal-405', 405],
    ['not-ready-425', 425],
  ];
  const seen: Measurement[] = [];

  for (const [label, status] of decidedRefusals) {
    seen.push(await measure(label, [{ kind: 'response', status, body: `{"error":"${label}"}` }], ctx));
  }
  // Re-measure the blocked-code case through the same real app entry point, not a policy helper.
  seen.push(await measure('blocked-code-remeasurement', [{ kind: 'response', status: 404, body: '{"error":"blocked-code"}' }], ctx));
  seen.push(await measure('busy-503-retries', [
    { kind: 'response', status: 503, body: 'busy', headers: { 'retry-after-ms': '10' } },
    { kind: 'response', status: 200, body: 'ok' },
  ], ctx));
  seen.push(await measure('disconnected-retries', [
    { kind: 'error', error: new Error('fetch failed: disconnected') },
    { kind: 'response', status: 200, body: 'ok' },
  ], ctx));

  const expected: ReadonlyArray<Readonly<Partial<Measurement> & { label: string; calls: number }>> = [
    ...decidedRefusals.map(([label, status]) => ({ label, calls: 1, errorStatus: status })),
    { label: 'blocked-code-remeasurement', calls: 1, errorStatus: 404 },
    { label: 'busy-503-retries', calls: 2, status: 200 },
    { label: 'disconnected-retries', calls: 2, status: 200 },
  ];
  const mismatches: string[] = [];
  for (const want of expected) {
    const got = seen.find(row => row.label === want.label);
    if (!got) {
      mismatches.push(`${want.label}: missing measurement`);
      continue;
    }
    if (got.calls !== want.calls) mismatches.push(`${want.label}: calls=${got.calls}, expected ${want.calls}`);
    if (want.status !== undefined && got.status !== want.status) mismatches.push(`${want.label}: status=${got.status}, expected ${want.status}`);
    if (want.errorStatus !== undefined && got.errorStatus !== want.errorStatus) mismatches.push(`${want.label}: errorStatus=${got.errorStatus}, expected ${want.errorStatus}`);
  }
  const busy = seen.find(row => row.label === 'busy-503-retries');
  const disconnected = seen.find(row => row.label === 'disconnected-retries');
  if ((busy?.delayMs ?? 0) < 5) mismatches.push(`busy-503-retries: delay=${busy?.delayMs ?? null}ms, expected at least 5ms`);
  if ((disconnected?.delayMs ?? 0) < 400) mismatches.push(`disconnected-retries: delay=${disconnected?.delayMs ?? null}ms, expected at least 400ms`);

  ctx.recorder.event('retry.done-when', {
    realEntryPoint: 'src/session-runtime/retry-api.ts:fetchApiWithRetry',
    decidedRefusalCalls: 1,
    transientRetryCalls: 2,
    blockedCodeRemeasured: true,
  });
  ctx.recorder.event('simkit.metric', { calls: seen.reduce((sum, row) => sum + row.calls, 0), completed: mismatches.length === 0 ? 1 : 0, failures: mismatches.length });
  return mismatches.length ? simWorldFailure(mismatches.join(' | '), 'retry refusal request counts') : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'SAME-REFUSAL-NOT-ASKED-AGAIN', title: 'same refusal asks once while busy and disconnected retry', run },
];
