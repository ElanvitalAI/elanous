import type { AppManifest } from './app-contract.js';
import { appManifestToOpenApi } from './app-openapi.js';

export interface AppApiRoleCheck {
  readonly method: 'POST';
  readonly path: string;
  /** `anon` exercises the contract's public-read role without minting a role token. */
  readonly role: string;
  readonly auth: 'declared' | 'anonymous' | 'undeclared';
  readonly expected: 'allow' | 'deny';
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid generated OpenAPI contract');
  return value as Record<string, unknown>;
}

/** Deterministic request/role cases from the same OpenAPI artifact used by the app API surface.
 * This is the matrix planning slice; transport, response-schema checks and the live deploy gate follow separately. */
export function planAppApiRoleChecks(manifest: AppManifest): AppApiRoleCheck[] {
  const spec = record(appManifestToOpenApi(manifest));
  const components = record(spec.components);
  const schemes = record(components.securitySchemes);
  let undeclared = '__undeclared_role__';
  while (Object.hasOwn(schemes, undeclared) || undeclared === 'anon') undeclared += '_';
  const roles: Array<{ role: string; auth: AppApiRoleCheck['auth'] }> = [
    ...Object.keys(schemes).filter(role => role !== 'public').sort().map(role => ({ role, auth: 'declared' as const })),
    { role: 'anon', auth: 'anonymous' },
    { role: undeclared, auth: 'undeclared' },
  ];
  const cases: AppApiRoleCheck[] = [];
  for (const [path, methods] of Object.entries(record(spec.paths)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const post = record(record(methods).post);
    const allow = post['x-elanous-allow'];
    if (!Array.isArray(allow) || allow.length === 0 || allow.some(role => typeof role !== 'string' || !Object.hasOwn(schemes, role))) {
      throw new Error('invalid role allow-list in generated OpenAPI contract');
    }
    const allowed = new Set<string>(allow);
    for (const { role, auth } of roles) {
      cases.push({ method: 'POST', path, role, auth,
        expected: auth === 'undeclared' ? 'deny' : allowed.has(auth === 'anonymous' ? 'public' : role) ? 'allow' : 'deny' });
    }
  }
  return cases;
}

export interface RecordedAppApiCall {
  readonly method: string;
  /** Contract-relative OpenAPI path (/rpc/... or /actions/...), not a production host URL. */
  readonly path: string;
  readonly role: string;
  readonly status: number;
  readonly response: unknown;
  readonly kind?: 'injection';
}

export interface AppApiCallMismatch {
  /** Ordinal locators deliberately exclude caller-controlled route names and response values. */
  readonly path: string;
  readonly reason: 'route' | 'method' | 'status' | 'response-type' | 'missing-field' | 'route-removed' | 'field-removed' | 'field-type-changed' | 'field-optional' | 'execution-mode-changed';
}

export interface AppApiBreakingChange {
  readonly path: string;
  readonly reason: 'route-removed' | 'field-removed' | 'field-type-changed' | 'field-optional' | 'execution-mode-changed';
}

/** Compare declared action output fields; diagnostics do not expose manifest values. */
export function compareAppApiVersions(previous: AppManifest, current: AppManifest): AppApiBreakingChange[] {
  const oldActions = record(previous.actions ?? {});
  const newActions = record(current.actions ?? {});
  const changes: AppApiBreakingChange[] = [];
  const oldRpc = record(previous.rpc ?? {});
  const newRpc = record(current.rpc ?? {});
  Object.keys(oldRpc).sort().forEach((name, index) => {
    if (!Object.hasOwn(newRpc, name)) changes.push({ path: `/rpc/@entry:${index}`, reason: 'route-removed' });
  });
  Object.keys(oldActions).sort().forEach((name, actionIndex) => {
    if (!Object.hasOwn(newActions, name)) {
      changes.push({ path: `/actions/@entry:${actionIndex}`, reason: 'route-removed' });
      return;
    }
    const oldAction = record(oldActions[name]);
    const newAction = record(newActions[name]);
    if ((oldAction.async === true) !== (newAction.async === true)) {
      changes.push({ path: `/actions/@entry:${actionIndex}/async`, reason: 'execution-mode-changed' });
    }
    const oldOutput = record(oldAction.output ?? {});
    const newOutput = record(newAction.output ?? {});
    Object.keys(oldOutput).sort().forEach((field, fieldIndex) => {
      const path = `/actions/@entry:${actionIndex}/output/@field:${fieldIndex}`;
      if (!Object.hasOwn(newOutput, field)) changes.push({ path, reason: 'field-removed' });
      else {
        const type = (definition: unknown) => typeof definition === 'string' ? definition : record(definition).type;
        if (type(oldOutput[field]) !== type(newOutput[field])) changes.push({ path, reason: 'field-type-changed' });
        if (!isOptionalOutput(oldOutput[field]) && isOptionalOutput(newOutput[field])) changes.push({ path, reason: 'field-optional' });
      }
    });
  });
  return changes;
}

export interface AppApiCheckReceipt {
  readonly world: 'simulation';
  readonly ok: boolean;
  readonly checkedCalls: number;
  /** Receipt consumers must tolerate future mismatch reasons; producers remain strictly typed. */
  readonly mismatches: readonly { readonly path: string; readonly reason: string }[];
  /** Stable call ordinals to replay against the fake host; never includes bodies or credentials. */
  readonly rerun: { readonly callIndexes: readonly number[] };
}

function isOptionalOutput(definition: unknown): boolean {
  return typeof definition === 'object' && definition !== null && Object.hasOwn(definition, 'default');
}

function matchesField(value: unknown, definition: unknown): boolean {
  const type = typeof definition === 'string' ? definition : record(definition).type;
  switch (type) {
    case 'int': return typeof value === 'number' && Number.isSafeInteger(value);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'boolean': return typeof value === 'boolean';
    case 'json': return value !== undefined;
    case 'text': case 'timestamp': case 'object-ref': return typeof value === 'string';
    default: return false;
  }
}

/** Compare captured fake-host calls with the implementation manifest. This receipt is simulation
 * evidence only: it neither runs network requests nor authorizes a production deployment gate.
 * Replaying rerun.callIndexes after repairing a host yields an independent new receipt. */
export function checkRecordedAppApiCalls(
  manifest: AppManifest,
  calls: readonly RecordedAppApiCall[],
  previous?: AppManifest,
): AppApiCheckReceipt {
  const matrix = planAppApiRoleChecks(manifest);
  const mismatches: AppApiCallMismatch[] = previous ? compareAppApiVersions(previous, manifest) : [];
  const rerun = new Set<number>();
  calls.forEach((call, index) => {
    const at = `/calls/${index}`;
    const issue = (path: string, reason: AppApiCallMismatch['reason']) => {
      mismatches.push({ path, reason });
      rerun.add(index);
    };
    const routes = matrix.filter(item => item.path === call.path);
    if (routes.length === 0) { issue(`${at}/path`, 'route'); return; }
    if (call.method !== 'POST') { issue(`${at}/method`, 'method'); return; }
    if (call.kind === 'injection') {
      if (![400, 401, 403, 422].includes(call.status)) issue(`${at}/status`, 'status');
      return;
    }
    const allowed = routes.some(item => item.role === call.role && item.expected === 'allow');
    const actionName = call.path.startsWith('/actions/') ? decodeURIComponent(call.path.slice('/actions/'.length)) : undefined;
    const declaration = actionName === undefined ? undefined : record(record(manifest.actions)[actionName]);
    const expectedStatus = allowed ? declaration?.async === true ? 202 : 200 : 403;
    if (call.status !== expectedStatus && !(!allowed && call.status === 401)) { issue(`${at}/status`, 'status'); return; }
    if (!allowed) return;
    if (!call.response || typeof call.response !== 'object' || Array.isArray(call.response)) {
      issue(`${at}/response`, 'response-type'); return;
    }
    const body = call.response as Record<string, unknown>;
    if (!declaration) {
      if (!Array.isArray(body.rows)) issue(`${at}/response/rows`, 'response-type');
      return;
    }
    if (body.ok !== true) issue(`${at}/response/ok`, 'response-type');
    if (declaration.async === true) {
      if (typeof body.jobId !== 'string' || body.jobId.length === 0) issue(`${at}/response/jobId`, 'response-type');
      return;
    }
    if (declaration.output === undefined) return;
    Object.entries(record(declaration.output)).forEach(([name, definition], fieldIndex) => {
      const location = `${at}/response/@field:${fieldIndex}`;
      if (!Object.hasOwn(body, name)) {
        if (!isOptionalOutput(definition)) issue(location, 'missing-field');
      } else if (!matchesField(body[name], definition)) issue(location, 'response-type');
    });
  });
  if (calls.length === 0) mismatches.push({ path: '/calls', reason: 'missing-field' });
  return { world: 'simulation', ok: mismatches.length === 0, checkedCalls: calls.length,
    mismatches, rerun: { callIndexes: [...rerun] } };
}

export interface AppApiMatrixCheck {
  readonly ok: boolean;
  readonly missing: readonly AppApiRoleCheck[];
  readonly receipt: AppApiCheckReceipt;
}

/** Require an observed exchange for every declared endpoint and role, not merely a nonempty capture. */
export function checkCompleteAppApiMatrix(
  manifest: AppManifest,
  calls: readonly RecordedAppApiCall[],
  previous?: AppManifest,
): AppApiMatrixCheck {
  const expected = planAppApiRoleChecks(manifest);
  const missing = expected.filter(item => !calls.some(call =>
    call.kind !== 'injection' && call.method === item.method && call.path === item.path && call.role === item.role));
  const receipt = checkRecordedAppApiCalls(manifest, calls, previous);
  return { ok: expected.length > 0 && missing.length === 0 && receipt.ok, missing, receipt };
}

export interface AppApiCallRecorder {
  /** Record a single contract-relative app API call (`/rpc/*` or `/actions/*`). */
  record(call: RecordedAppApiCall): void;
  /**
   * Wrap a fake-host/app request handler to automatically capture `/rpc/*` and `/actions/*`
   * exchanges into `RecordedAppApiCall` entries without mutating the returned Response.
   */
  capture<TResponse extends Response | undefined>(
    handler: (req: Request) => TResponse | Promise<TResponse>,
    role: string,
    kind?: 'injection',
  ): (req: Request) => Promise<TResponse>;
  /** Return an independent snapshot of all captured calls in execution order. */
  calls(): RecordedAppApiCall[];
  /** Evaluate all captured calls against the given implementation manifest. */
  check(manifest: AppManifest): AppApiCheckReceipt;
}

function extractContractPath(url: string, appSlug?: string): string | null {
  try {
    const pathname = new URL(url, 'http://app-sim.local').pathname;
    const action = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/actions\/([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(pathname);
    if (action) return appSlug !== undefined && action[1] === appSlug ? `/actions/${action[2]}` : null;
    if (pathname.startsWith('/__rpc/')) return `/rpc/${pathname.slice('/__rpc/'.length)}`;
    if (pathname.startsWith('/rpc/') || pathname.startsWith('/actions/')) return pathname;
    return null;
  } catch {
    return null;
  }
}

/**
 * Producer seam for APP-API-CONTRACT-CHECK-WIRE: captures simulated `/rpc/*` and `/actions/*`
 * exchanges from a request handler and feeds them directly into `checkRecordedAppApiCalls`.
 */
export function createAppApiCallRecorder(appSlug?: string): AppApiCallRecorder {
  const captured: RecordedAppApiCall[] = [];
  return {
    record(call: RecordedAppApiCall) {
      captured.push({
        method: call.method.toUpperCase(),
        path: call.path,
        role: call.role,
        status: call.status,
        response: structuredClone(call.response),
        ...(call.kind ? { kind: call.kind } : {}),
      });
    },
    capture<TResponse extends Response | undefined>(
      handler: (req: Request) => TResponse | Promise<TResponse>,
      role: string,
      kind?: 'injection',
    ): (req: Request) => Promise<TResponse> {
      return async (req: Request): Promise<TResponse> => {
        const res = await handler(req);
        const contractPath = extractContractPath(req.url, appSlug);
        if (res && contractPath) {
          let body: unknown = undefined;
          try {
            body = await res.clone().json();
          } catch {
            body = undefined;
          }
          captured.push({
            method: req.method.toUpperCase(),
            path: contractPath,
            role,
            status: res.status,
            response: body,
            ...(kind ? { kind } : {}),
          });
        }
        return res;
      };
    },
    calls(): RecordedAppApiCall[] {
      return structuredClone(captured);
    },
    check(manifest: AppManifest): AppApiCheckReceipt {
      return checkRecordedAppApiCalls(manifest, captured);
    },
  };
}
