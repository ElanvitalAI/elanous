// MKT-VTS-ORDER-CONTRACT (0.4.13 P2) — KIS mock/paper-trading (VTS) order contract.
// Enforces:
//   1. Decision-ID lock (`open_decision_id` must be recorded and valid before opening)
//   2. Strict `cred:kis-vts.*` credential namespace (zero real KIS secret sharing)
//   3. Strict VTS host & VTS TR-ID enforcement (`VTTC0802U` / `VTTC0801U` only)

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface KisVtsOrderPolicy {
  readonly version: 1;
  readonly contractId: string;
  readonly openDecisionId: string | null;
  readonly decisionIdPattern: string;
  readonly allowedCredentialPrefix: string;
  readonly requiredCredentials: readonly string[];
  readonly forbiddenCredentialPrefixes: readonly string[];
  readonly allowedHost: string;
  readonly forbiddenHosts: readonly string[];
  readonly trIds: {
    readonly buy: string;
    readonly sell: string;
  };
}

export interface KisVtsOrderRequest {
  readonly clientOrderId: string;
  readonly symbol: string;
  readonly side: 'buy' | 'sell';
  readonly quantity: number;
  readonly price: number;
  readonly host?: string;
  readonly credentialRefs: readonly string[];
}

export interface KisVtsTransportPayload {
  readonly host: string;
  readonly trId: string;
  readonly symbol: string;
  readonly side: 'buy' | 'sell';
  readonly quantity: number;
  readonly price: number;
  readonly clientOrderId: string;
}

export interface KisVtsTransportResponse {
  readonly orderId: string;
  readonly status: 'accepted' | 'filled';
  readonly trId: string;
}

export interface KisVtsTransport {
  submitVtsOrder(payload: KisVtsTransportPayload): Promise<KisVtsTransportResponse>;
}

export type KisVtsOrderResult =
  | {
      readonly ok: true;
      readonly contractId: string;
      readonly decisionId: string;
      readonly orderId: string;
      readonly status: 'accepted' | 'filled';
      readonly host: string;
      readonly trId: string;
      readonly credentialRefs: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code:
        | 'invalid-policy'
        | 'contract-locked-pending-decision'
        | 'invalid-decision-id'
        | 'forbidden-real-credential'
        | 'missing-vts-credential'
        | 'forbidden-real-host'
        | 'invalid-order-input';
      readonly reason: string;
    };

export const DEFAULT_KIS_VTS_POLICY_PATH = join(
  resolve(import.meta.dir, '../..'),
  'graphs/policies/mkt-vts-order-contract.yaml',
);

function strList(v: unknown, label: string): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'string' || !x.trim())) {
    throw new Error(`mkt-vts-order-contract policy: ${label} must be a non-empty string list`);
  }
  return v.map((x) => x.trim());
}

/** Parse and validate graphs/policies/mkt-vts-order-contract.yaml (fail-closed). */
export function parseKisVtsOrderPolicy(yamlText: string): KisVtsOrderPolicy {
  const raw = parseYaml(yamlText) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) {
    throw new Error('mkt-vts-order-contract policy: version must be 1');
  }
  const decisionRaw = raw.open_decision_id;
  if (decisionRaw !== null && decisionRaw !== undefined && typeof decisionRaw !== 'string') {
    throw new Error('mkt-vts-order-contract policy: open_decision_id must be string or null');
  }
  const trIdsRaw = (raw.tr_ids ?? {}) as Record<string, unknown>;
  if (typeof trIdsRaw.buy !== 'string' || typeof trIdsRaw.sell !== 'string'
    || !trIdsRaw.buy.startsWith('V') || !trIdsRaw.sell.startsWith('V')) {
    throw new Error('mkt-vts-order-contract policy: tr_ids.buy and tr_ids.sell must be VTS (V*) TR IDs');
  }

  return {
    version: 1,
    contractId: typeof raw.contract_id === 'string' && raw.contract_id.trim() ? raw.contract_id.trim() : 'kis-vts.order@1',
    openDecisionId: typeof decisionRaw === 'string' && decisionRaw.trim() ? decisionRaw.trim() : null,
    decisionIdPattern: typeof raw.decision_id_pattern === 'string' && raw.decision_id_pattern.trim()
      ? raw.decision_id_pattern.trim()
      : '^DEC-[A-Z0-9_-]{3,40}$',
    allowedCredentialPrefix: typeof raw.allowed_credential_prefix === 'string' && raw.allowed_credential_prefix.trim()
      ? raw.allowed_credential_prefix.trim()
      : 'cred:kis-vts.',
    requiredCredentials: strList(raw.required_credentials, 'required_credentials'),
    forbiddenCredentialPrefixes: strList(raw.forbidden_credential_prefixes, 'forbidden_credential_prefixes'),
    allowedHost: typeof raw.allowed_host === 'string' && raw.allowed_host.trim()
      ? raw.allowed_host.trim()
      : 'openapivts.koreainvestment.com:29443',
    forbiddenHosts: strList(raw.forbidden_hosts, 'forbidden_hosts'),
    trIds: { buy: trIdsRaw.buy.trim(), sell: trIdsRaw.sell.trim() },
  };
}

export function loadKisVtsOrderPolicy(path = DEFAULT_KIS_VTS_POLICY_PATH): KisVtsOrderPolicy {
  if (!existsSync(path)) throw new Error(`mkt-vts-order-contract policy missing: ${path}`);
  return parseKisVtsOrderPolicy(readFileSync(path, 'utf8'));
}

/** Validate credential references strictly belong to cred:kis-vts.* and never reference real KIS secrets. */
export function validateVtsCredentials(
  credentialRefs: readonly string[],
  policy: KisVtsOrderPolicy,
): { readonly ok: true } | { readonly ok: false; readonly code: 'forbidden-real-credential' | 'missing-vts-credential'; readonly reason: string } {
  const normalized = credentialRefs.map((c) => c.trim()).filter(Boolean);
  for (const ref of normalized) {
    if (policy.forbiddenCredentialPrefixes.some((prefix) => ref.startsWith(prefix))) {
      return {
        ok: false,
        code: 'forbidden-real-credential',
        reason: `real KIS credential '${ref}' is strictly forbidden in VTS order contract (must use ${policy.allowedCredentialPrefix}*)`,
      };
    }
    if (!ref.startsWith(policy.allowedCredentialPrefix)) {
      return {
        ok: false,
        code: 'forbidden-real-credential',
        reason: `credential '${ref}' is outside allowed VTS namespace '${policy.allowedCredentialPrefix}*'`,
      };
    }
  }
  const refSet = new Set(normalized);
  for (const req of policy.requiredCredentials) {
    if (!refSet.has(req)) {
      return {
        ok: false,
        code: 'missing-vts-credential',
        reason: `missing required VTS credential: ${req}`,
      };
    }
  }
  return { ok: true };
}

/** Deterministic in-memory VTS paper-order fixture transport for isolated test universes. */
export function createKisVtsFixtureTransport(): KisVtsTransport & { readonly submitted: KisVtsTransportPayload[] } {
  const submitted: KisVtsTransportPayload[] = [];
  return {
    submitted,
    async submitVtsOrder(payload: KisVtsTransportPayload): Promise<KisVtsTransportResponse> {
      submitted.push(payload);
      return {
        orderId: `VTS-${payload.clientOrderId}-${submitted.length}`,
        status: 'accepted',
        trId: payload.trId,
      };
    },
  };
}

/** Execute a paper order strictly under the KIS VTS contract (fail-closed on lock, real secret, or real host). */
export async function executeKisVtsOrder(
  request: KisVtsOrderRequest,
  policy: KisVtsOrderPolicy | null,
  transport: KisVtsTransport,
): Promise<KisVtsOrderResult> {
  if (!policy) {
    return { ok: false, code: 'invalid-policy', reason: 'KIS VTS order contract policy unavailable (fail-closed)' };
  }

  // 1) Decision lock gate
  if (!policy.openDecisionId) {
    return {
      ok: false,
      code: 'contract-locked-pending-decision',
      reason: 'KIS VTS order contract is closed until open_decision_id is recorded in policy',
    };
  }
  const decisionPattern = new RegExp(policy.decisionIdPattern, 'u');
  if (!decisionPattern.test(policy.openDecisionId)) {
    return {
      ok: false,
      code: 'invalid-decision-id',
      reason: `open_decision_id '${policy.openDecisionId}' does not match ${policy.decisionIdPattern}`,
    };
  }

  // 2) Strict cred:kis-vts.* isolation gate (0 real-secret sharing)
  const credCheck = validateVtsCredentials(request.credentialRefs, policy);
  if (!credCheck.ok) return credCheck;

  // 3) Strict VTS host gate
  const host = (request.host ?? policy.allowedHost).trim();
  if (policy.forbiddenHosts.includes(host) || host !== policy.allowedHost) {
    return {
      ok: false,
      code: 'forbidden-real-host',
      reason: `host '${host}' is forbidden in VTS order contract (allowed host: ${policy.allowedHost})`,
    };
  }

  // 4) Order input check
  if (typeof request.clientOrderId !== 'string' || !request.clientOrderId.trim()
    || (request.side !== 'buy' && request.side !== 'sell')
    || typeof request.symbol !== 'string' || !request.symbol.trim()
    || !Number.isInteger(request.quantity) || request.quantity <= 0 || !Number.isFinite(request.price) || request.price <= 0) {
    return {
      ok: false,
      code: 'invalid-order-input',
      reason: 'VTS order requires non-empty symbol, positive integer quantity, and positive price',
    };
  }

  const trId = request.side === 'buy' ? policy.trIds.buy : policy.trIds.sell;
  const response = await transport.submitVtsOrder({
    host,
    trId,
    symbol: request.symbol.trim().toUpperCase(),
    side: request.side,
    quantity: request.quantity,
    price: request.price,
    clientOrderId: request.clientOrderId.trim(),
  });

  return {
    ok: true,
    contractId: policy.contractId,
    decisionId: policy.openDecisionId,
    orderId: response.orderId,
    status: response.status,
    host,
    trId: response.trId,
    credentialRefs: [...request.credentialRefs],
  };
}
