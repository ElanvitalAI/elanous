// FINANCE-ACCOUNTS-READ-ONLY (0.4.28 P1) — Read-only Korea Investment (KIS) & Toss Securities
// account connection. Credentials stay exclusively in the local computer's vault and never
// reach any server, log, or AI text. Every order-placement call is unconditionally refused.

import {
  deleteCredentialSlotAsync,
  listCredentialSlotsAsync,
  setCredentialSlotBatchAsync,
} from '../nexus/config/secrets/cred-slots.js';
import {
  marketSecretLookup,
  type MarketSecretLookup,
} from '../graph-runner/capability-providers/market-data/market-secrets.js';
import type { StockFetch } from '../graph-runner/capability-providers/market-data/stock-common.js';

export type BrokerId = 'kis' | 'toss';

export interface KisAccountCredentials {
  readonly appKey: string;
  readonly appSecret: string;
  readonly account: string;
}

export interface TossAccountCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly accountSeq: string;
  readonly baseUrl?: string;
}

export type ConnectAccountInput =
  | { readonly broker: 'kis'; readonly credentials: KisAccountCredentials }
  | { readonly broker: 'toss'; readonly credentials: TossAccountCredentials };

export interface ConnectedAccountSummary {
  readonly broker: BrokerId;
  readonly connected: boolean;
  readonly readOnly: true;
  readonly accountMask: string;
  readonly credentialRefs: readonly string[];
}

export interface AccountHolding {
  readonly broker: BrokerId;
  readonly accountMask: string;
  readonly symbol: string;
  readonly name: string;
  readonly quantity: number;
  readonly averagePrice: number;
  readonly currentPrice: number;
  readonly marketValue: number;
  readonly unrealizedPnl: number;
  readonly currency: 'KRW' | 'USD';
}

export interface AccountTrade {
  readonly broker: BrokerId;
  readonly accountMask: string;
  readonly tradeId: string;
  readonly symbol: string;
  readonly name: string;
  readonly side: 'buy' | 'sell';
  readonly quantity: number;
  readonly price: number;
  readonly executedAt: string;
  readonly currency: 'KRW' | 'USD';
}

export interface CombinedAccountsView {
  readonly readOnly: true;
  readonly accounts: readonly ConnectedAccountSummary[];
  readonly holdings: readonly AccountHolding[];
  readonly trades: readonly AccountTrade[];
  readonly totalsByCurrency: Readonly<Record<string, { readonly marketValue: number; readonly unrealizedPnl: number }>>;
  readonly summaryText: string;
}

export interface OrderRefusalResult {
  readonly ok: false;
  readonly refused: true;
  readonly code: 'read-only-order-refused';
  readonly reason: string;
}

export interface FinanceAccountsDeps {
  readonly lookupSecret?: MarketSecretLookup;
  readonly listSlots?: typeof listCredentialSlotsAsync;
  readonly setSlotBatch?: typeof setCredentialSlotBatchAsync;
  readonly deleteSlot?: typeof deleteCredentialSlotAsync;
  readonly fetcher?: StockFetch;
  readonly now?: () => Date;
  readonly kisMode?: 'real' | 'vts';
  readonly log?: (event: string, meta?: Readonly<Record<string, unknown>>) => void;
}

export class ReadOnlyOrderRefusedError extends Error {
  readonly code = 'read-only-order-refused' as const;
  constructor(message = 'Read-only account connection refuses every order-placement call.') {
    super(message);
    this.name = 'ReadOnlyOrderRefusedError';
  }
}

const KIS_CREDENTIAL_REFS = ['cred:kis.app_key', 'cred:kis.app_secret', 'cred:kis.account'] as const;
const TOSS_CREDENTIAL_REFS = ['cred:toss.client_id', 'cred:toss.client_secret', 'cred:toss.account_seq'] as const;

const KIS_ALLOWED_HOSTS = new Set([
  'openapi.koreainvestment.com:9443',
  'openapivts.koreainvestment.com:29443',
]);
const KIS_ALLOWED_PATHS = new Set([
  '/oauth2/tokenP',
  '/uapi/domestic-stock/v1/trading/inquire-balance',
  '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
]);
const KIS_ALLOWED_TR_IDS = new Set([
  'TTTC8434R',
  'VTTC8434R',
  'TTTC8001R',
  'VTTC8001R',
]);

const ORDER_PATH_OR_TR_PATTERN = /\/orders?(?:\/|$|\?)|order-|TTTC080[12]U|VTTC080[12]U/i;

function assertValidSecretField(name: string, value: unknown): string {
  if (typeof value !== 'string') throw new Error(`Invalid ${name}: expected string`);
  const trimmed = value.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    throw new Error(`Invalid ${name}: must be non-empty single-line text`);
  }
  return trimmed;
}

function normalizeKisAccount(raw: string): { cano: string; acntPrdtCd: string; mask: string } {
  const digits = assertValidSecretField('account', raw).replace(/-/g, '');
  if (!/^\d{10}$/.test(digits)) {
    throw new Error('Invalid Korea Investment account number: expected 10 digits');
  }
  return {
    cano: digits.slice(0, 8),
    acntPrdtCd: digits.slice(8, 10),
    mask: `****${digits.slice(-4)}`,
  };
}

function maskAccountId(raw: string): string {
  const cleaned = raw.trim().replace(/-/g, '');
  if (cleaned.length <= 4) return '****';
  return `****${cleaned.slice(-4)}`;
}

function validateTossBaseUrl(raw?: string): string {
  if (raw === undefined || !raw.trim()) return 'https://openapi.tossinvest.com';
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'https:') throw new Error('Invalid Toss base URL: HTTPS required');
  if (parsed.hostname !== 'openapi.tossinvest.com' && !parsed.hostname.endsWith('.tossinvest.com')) {
    throw new Error('Invalid Toss base URL: must be a tossinvest.com host');
  }
  return parsed.origin;
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

export function assertReadOnlyBrokerRequest(broker: BrokerId, url: string, trId?: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') {
    throw new ReadOnlyOrderRefusedError('Broker connection requires HTTPS.');
  }
  if (ORDER_PATH_OR_TR_PATTERN.test(parsed.pathname) || (trId && ORDER_PATH_OR_TR_PATTERN.test(trId))) {
    throw new ReadOnlyOrderRefusedError('Read-only account connection refuses every order-placement call.');
  }
  for (const param of ['appkey', 'appsecret', 'client_id', 'client_secret', 'access_token', 'token']) {
    if (parsed.searchParams.has(param)) {
      throw new Error('Credentials must never be placed in URL query parameters.');
    }
  }
  if (broker === 'kis') {
    if (!KIS_ALLOWED_HOSTS.has(parsed.host)) {
      throw new Error('Unexpected Korea Investment host.');
    }
    if (!KIS_ALLOWED_PATHS.has(parsed.pathname)) {
      throw new ReadOnlyOrderRefusedError('Korea Investment path is not in the read-only allowlist.');
    }
    if (trId !== undefined && !KIS_ALLOWED_TR_IDS.has(trId)) {
      throw new ReadOnlyOrderRefusedError('Korea Investment TR_ID is not in the read-only allowlist.');
    }
    return;
  }
  if (parsed.hostname !== 'openapi.tossinvest.com' && !parsed.hostname.endsWith('.tossinvest.com')) {
    throw new Error('Unexpected Toss Securities host.');
  }
  const tossReadOnlyPath =
    parsed.pathname === '/oauth2/token' ||
    /^\/api\/v1\/(?:accounts\/[^/]+\/)?(?:holdings|trades)$/.test(parsed.pathname);
  if (!tossReadOnlyPath) {
    throw new ReadOnlyOrderRefusedError('Toss Securities path is not in the read-only allowlist.');
  }
}

/** Store a person's broker credentials exclusively in the local computer's vault. */
export async function connectFinanceAccount(
  input: ConnectAccountInput,
  deps: Pick<FinanceAccountsDeps, 'setSlotBatch' | 'log'> = {},
): Promise<ConnectedAccountSummary> {
  const setBatch = deps.setSlotBatch ?? setCredentialSlotBatchAsync;
  if (input.broker === 'kis') {
    const appKey = assertValidSecretField('appKey', input.credentials.appKey);
    const appSecret = assertValidSecretField('appSecret', input.credentials.appSecret);
    const { mask } = normalizeKisAccount(input.credentials.account);
    await setBatch({
      'cred:kis.app_key': appKey,
      'cred:kis.app_secret': appSecret,
      'cred:kis.account': input.credentials.account.trim(),
    });
    deps.log?.('finance.account.connected', { broker: 'kis', accountMask: mask, readOnly: true });
    return {
      broker: 'kis',
      connected: true,
      readOnly: true,
      accountMask: mask,
      credentialRefs: KIS_CREDENTIAL_REFS,
    };
  }
  const clientId = assertValidSecretField('clientId', input.credentials.clientId);
  const clientSecret = assertValidSecretField('clientSecret', input.credentials.clientSecret);
  const accountSeq = assertValidSecretField('accountSeq', input.credentials.accountSeq);
  const baseUrl = validateTossBaseUrl(input.credentials.baseUrl);
  const batch: Record<string, string> = {
    'cred:toss.client_id': clientId,
    'cred:toss.client_secret': clientSecret,
    'cred:toss.account_seq': accountSeq,
  };
  if (input.credentials.baseUrl !== undefined && input.credentials.baseUrl.trim()) {
    batch['cred:toss.base_url'] = baseUrl;
  }
  await setBatch(batch);
  const mask = maskAccountId(accountSeq);
  deps.log?.('finance.account.connected', { broker: 'toss', accountMask: mask, readOnly: true });
  return {
    broker: 'toss',
    connected: true,
    readOnly: true,
    accountMask: mask,
    credentialRefs: TOSS_CREDENTIAL_REFS,
  };
}

/** Remove a broker's credentials from the local vault. */
export async function disconnectFinanceAccount(
  broker: BrokerId,
  deps: Pick<FinanceAccountsDeps, 'deleteSlot' | 'log'> = {},
): Promise<{ readonly broker: BrokerId; readonly disconnected: boolean }> {
  const remove = deps.deleteSlot ?? deleteCredentialSlotAsync;
  const slots = broker === 'kis'
    ? KIS_CREDENTIAL_REFS
    : [...TOSS_CREDENTIAL_REFS, 'cred:toss.base_url'];
  let removedAny = false;
  for (const id of slots) {
    if (await remove(id)) removedAny = true;
  }
  deps.log?.('finance.account.disconnected', { broker, disconnected: removedAny });
  return { broker, disconnected: removedAny };
}

/** Inspect connection metadata from the local vault without reading secret values. */
export async function getFinanceAccountsStatus(
  deps: Pick<FinanceAccountsDeps, 'listSlots'> = {},
): Promise<readonly ConnectedAccountSummary[]> {
  const list = deps.listSlots ?? listCredentialSlotsAsync;
  const slots = await list();
  const present = new Set(slots.filter((s) => s.present).map((s) => s.id as string));
  const kisConnected = KIS_CREDENTIAL_REFS.every((id) => present.has(id));
  const tossConnected = TOSS_CREDENTIAL_REFS.every((id) => present.has(id));
  return [
    {
      broker: 'kis',
      connected: kisConnected,
      readOnly: true,
      accountMask: kisConnected ? 'vault:connected' : 'not-connected',
      credentialRefs: KIS_CREDENTIAL_REFS,
    },
    {
      broker: 'toss',
      connected: tossConnected,
      readOnly: true,
      accountMask: tossConnected ? 'vault:connected' : 'not-connected',
      credentialRefs: TOSS_CREDENTIAL_REFS,
    },
  ];
}

function asFiniteNumber(value: unknown, field: string): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  if (!Number.isFinite(num)) throw new Error(`Invalid numeric field: ${field}`);
  return num;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object`);
  }
  return value as Record<string, unknown>;
}

async function fetchBrokerJson(
  fetcher: StockFetch,
  broker: BrokerId,
  url: string,
  init: RequestInit,
  secretsToRedact: readonly string[],
  trId?: string,
): Promise<Record<string, unknown>> {
  assertReadOnlyBrokerRequest(broker, url, trId);
  let res: Awaited<ReturnType<StockFetch>>;
  try {
    res = await fetcher(url, { ...init, redirect: 'error' });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'network error';
    throw new Error(redactSecrets(`${broker} request failed: ${msg}`, secretsToRedact));
  }
  if (!res.ok) {
    const status = 'status' in res && typeof res.status === 'number' ? res.status : 'unknown';
    throw new Error(`${broker} request failed with HTTP ${status}`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error(`${broker} returned invalid JSON`);
  }
  return asRecord(body, `${broker} response`);
}

function formatKisDate(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

function parseKisExecutedAt(ordDt: unknown, ordTmd: unknown): string {
  const d = typeof ordDt === 'string' ? ordDt.trim() : '';
  const t = typeof ordTmd === 'string' ? ordTmd.trim() : '';
  if (/^\d{8}$/.test(d) && /^\d{6}$/.test(t)) {
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}+09:00`;
  }
  if (/^\d{8}$/.test(d)) {
    return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00+09:00`;
  }
  throw new Error('Invalid KIS trade timestamp');
}

export interface ReadOnlyFinanceConnection {
  readonly readOnly: true;
  readHoldingsAndTrades(options?: {
    readonly brokers?: readonly BrokerId[];
    readonly tradeDays?: number;
  }): Promise<CombinedAccountsView>;
  placeOrder(order?: unknown): Promise<OrderRefusalResult>;
  submitOrder(order?: unknown): Promise<OrderRefusalResult>;
  executeOrder(order?: unknown): Promise<OrderRefusalResult>;
  cancelOrder(order?: unknown): Promise<OrderRefusalResult>;
}

/** Create a read-only connection that reads broker keys from the local vault and refuses all orders. */
export function createReadOnlyFinanceConnection(deps: FinanceAccountsDeps = {}): ReadOnlyFinanceConnection {
  const lookup = deps.lookupSecret ?? marketSecretLookup;
  const fetcher = deps.fetcher ?? fetch;
  const now = deps.now ?? (() => new Date());
  const kisMode = deps.kisMode ?? 'real';

  const refuseOrder = async (): Promise<OrderRefusalResult> => {
    deps.log?.('finance.account.order_refused', { readOnly: true });
    return {
      ok: false,
      refused: true,
      code: 'read-only-order-refused',
      reason: 'Read-only account connection refuses every order-placement call.',
    };
  };

  async function readKisAccount(): Promise<{
    account: ConnectedAccountSummary;
    holdings: AccountHolding[];
    trades: AccountTrade[];
  }> {
    const [appKey, appSecret, accountRaw] = await Promise.all([
      lookup('cred:kis.app_key'),
      lookup('cred:kis.app_secret'),
      lookup('cred:kis.account'),
    ]);
    if (!appKey?.trim() || !appSecret?.trim() || !accountRaw?.trim()) {
      throw new Error('Missing Korea Investment credentials in local vault');
    }
    const { cano, acntPrdtCd, mask } = normalizeKisAccount(accountRaw);
    const secrets = [appKey, appSecret, accountRaw];
    const base = kisMode === 'vts'
      ? 'https://openapivts.koreainvestment.com:29443'
      : 'https://openapi.koreainvestment.com:9443';

    const tokenPayload = await fetchBrokerJson(
      fetcher,
      'kis',
      `${base}/oauth2/tokenP`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', appkey: appKey, appsecret: appSecret }),
      },
      secrets,
    );
    const accessToken = tokenPayload.access_token;
    if (typeof accessToken !== 'string' || !accessToken.trim()) {
      throw new Error('KIS OAuth response missing access_token');
    }
    const allSecrets = [...secrets, accessToken];

    const balanceTrId = kisMode === 'vts' ? 'VTTC8434R' : 'TTTC8434R';
    const balanceParams = new URLSearchParams({
      CANO: cano,
      ACNT_PRDT_CD: acntPrdtCd,
      AFHR_FLPR_YN: 'N',
      OFL_YN: '',
      INQR_DVSN: '02',
      UNPR_DVSN: '01',
      FUND_STTL_ICLD_YN: 'N',
      FNCG_AMT_AUTO_RDPT_YN: 'N',
      PRCS_DVSN: '00',
      CTX_AREA_FK100: '',
      CTX_AREA_NK100: '',
    });
    const balanceData = await fetchBrokerJson(
      fetcher,
      'kis',
      `${base}/uapi/domestic-stock/v1/trading/inquire-balance?${balanceParams}`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${accessToken}`,
          appkey: appKey,
          appsecret: appSecret,
          tr_id: balanceTrId,
          'content-type': 'application/json',
        },
      },
      allSecrets,
      balanceTrId,
    );
    if (balanceData.rt_cd !== '0' || !Array.isArray(balanceData.output1)) {
      throw new Error('KIS holdings inquiry failed');
    }
    const holdings: AccountHolding[] = balanceData.output1.map((raw) => {
      const row = asRecord(raw, 'KIS holding');
      const symbol = assertValidSecretField('KIS symbol', row.pdno);
      const name = typeof row.prdt_name === 'string' && row.prdt_name.trim() ? row.prdt_name.trim() : symbol;
      return {
        broker: 'kis',
        accountMask: mask,
        symbol,
        name,
        quantity: asFiniteNumber(row.hldg_qty, 'hldg_qty'),
        averagePrice: asFiniteNumber(row.pchs_avg_pric, 'pchs_avg_pric'),
        currentPrice: asFiniteNumber(row.prpr, 'prpr'),
        marketValue: asFiniteNumber(row.evlu_amt, 'evlu_amt'),
        unrealizedPnl: asFiniteNumber(row.evlu_pfls_amt, 'evlu_pfls_amt'),
        currency: 'KRW',
      };
    });

    const tradeTrId = kisMode === 'vts' ? 'VTTC8001R' : 'TTTC8001R';
    const endDate = now();
    const startDate = new Date(endDate.getTime() - 30 * 86_400_000);
    const tradeParams = new URLSearchParams({
      CANO: cano,
      ACNT_PRDT_CD: acntPrdtCd,
      INQR_STRT_DT: formatKisDate(startDate),
      INQR_END_DT: formatKisDate(endDate),
      SLL_BUY_DVSN_CD: '00',
      INQR_DVSN: '00',
      PDNO: '',
      CCLD_DVSN: '01',
      ORD_GNO_BRNO: '',
      ODNO: '',
      INQR_DVSN_3: '00',
      INQR_DVSN_1: '',
      CTX_AREA_FK100: '',
      CTX_AREA_NK100: '',
    });
    const tradeData = await fetchBrokerJson(
      fetcher,
      'kis',
      `${base}/uapi/domestic-stock/v1/trading/inquire-daily-ccld?${tradeParams}`,
      {
        method: 'GET',
        headers: {
          authorization: `Bearer ${accessToken}`,
          appkey: appKey,
          appsecret: appSecret,
          tr_id: tradeTrId,
          'content-type': 'application/json',
        },
      },
      allSecrets,
      tradeTrId,
    );
    if (tradeData.rt_cd !== '0' || !Array.isArray(tradeData.output1)) {
      throw new Error('KIS trades inquiry failed');
    }
    const trades: AccountTrade[] = tradeData.output1.map((raw) => {
      const row = asRecord(raw, 'KIS trade');
      const symbol = assertValidSecretField('KIS trade symbol', row.pdno);
      const name = typeof row.prdt_name === 'string' && row.prdt_name.trim() ? row.prdt_name.trim() : symbol;
      const sideCode = String(row.sll_buy_dvsn_cd ?? '').trim();
      if (sideCode !== '01' && sideCode !== '02') {
        throw new Error('Invalid KIS trade side');
      }
      return {
        broker: 'kis',
        accountMask: mask,
        tradeId: assertValidSecretField('KIS tradeId', row.odno),
        symbol,
        name,
        side: sideCode === '01' ? 'sell' : 'buy',
        quantity: asFiniteNumber(row.tot_ccld_qty, 'tot_ccld_qty'),
        price: asFiniteNumber(row.avg_prvs, 'avg_prvs'),
        executedAt: parseKisExecutedAt(row.ord_dt, row.ord_tmd),
        currency: 'KRW',
      };
    });

    return {
      account: {
        broker: 'kis',
        connected: true,
        readOnly: true,
        accountMask: mask,
        credentialRefs: KIS_CREDENTIAL_REFS,
      },
      holdings,
      trades,
    };
  }

  async function readTossAccount(): Promise<{
    account: ConnectedAccountSummary;
    holdings: AccountHolding[];
    trades: AccountTrade[];
  }> {
    const [clientId, clientSecret, accountSeq, rawBaseUrl] = await Promise.all([
      lookup('cred:toss.client_id'),
      lookup('cred:toss.client_secret'),
      lookup('cred:toss.account_seq'),
      lookup('cred:toss.base_url'),
    ]);
    if (!clientId?.trim() || !clientSecret?.trim() || !accountSeq?.trim()) {
      throw new Error('Missing Toss Securities credentials in local vault');
    }
    const base = validateTossBaseUrl(rawBaseUrl);
    const mask = maskAccountId(accountSeq);
    const secrets = [clientId, clientSecret, accountSeq];

    const tokenBody = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    });
    const tokenPayload = await fetchBrokerJson(
      fetcher,
      'toss',
      `${base}/oauth2/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: tokenBody,
      },
      secrets,
    );
    const accessToken = tokenPayload.access_token;
    if (typeof accessToken !== 'string' || !accessToken.trim()) {
      throw new Error('Toss OAuth response missing access_token');
    }
    const allSecrets = [...secrets, accessToken];
    const encodedSeq = encodeURIComponent(accountSeq.trim());

    const holdingsData = await fetchBrokerJson(
      fetcher,
      'toss',
      `${base}/api/v1/accounts/${encodedSeq}/holdings`,
      { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } },
      allSecrets,
    );
    if (!Array.isArray(holdingsData.result)) {
      throw new Error('Toss holdings inquiry failed');
    }
    const holdings: AccountHolding[] = holdingsData.result.map((raw) => {
      const row = asRecord(raw, 'Toss holding');
      const currency = row.currency === 'USD' ? 'USD' : row.currency === 'KRW' ? 'KRW' : undefined;
      if (!currency) throw new Error('Invalid Toss holding currency');
      const symbol = assertValidSecretField('Toss symbol', row.symbol);
      const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : symbol;
      return {
        broker: 'toss',
        accountMask: mask,
        symbol,
        name,
        quantity: asFiniteNumber(row.quantity, 'quantity'),
        averagePrice: asFiniteNumber(row.averagePrice, 'averagePrice'),
        currentPrice: asFiniteNumber(row.currentPrice, 'currentPrice'),
        marketValue: asFiniteNumber(row.marketValue, 'marketValue'),
        unrealizedPnl: asFiniteNumber(row.unrealizedPnl, 'unrealizedPnl'),
        currency,
      };
    });

    const tradesData = await fetchBrokerJson(
      fetcher,
      'toss',
      `${base}/api/v1/accounts/${encodedSeq}/trades`,
      { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } },
      allSecrets,
    );
    if (!Array.isArray(tradesData.result)) {
      throw new Error('Toss trades inquiry failed');
    }
    const trades: AccountTrade[] = tradesData.result.map((raw) => {
      const row = asRecord(raw, 'Toss trade');
      const currency = row.currency === 'USD' ? 'USD' : row.currency === 'KRW' ? 'KRW' : undefined;
      if (!currency) throw new Error('Invalid Toss trade currency');
      if (row.side !== 'buy' && row.side !== 'sell') throw new Error('Invalid Toss trade side');
      if (typeof row.executedAt !== 'string' || Number.isNaN(Date.parse(row.executedAt))) {
        throw new Error('Invalid Toss trade timestamp');
      }
      const symbol = assertValidSecretField('Toss trade symbol', row.symbol);
      const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : symbol;
      return {
        broker: 'toss',
        accountMask: mask,
        tradeId: assertValidSecretField('Toss tradeId', row.tradeId ?? row.id),
        symbol,
        name,
        side: row.side,
        quantity: asFiniteNumber(row.quantity, 'quantity'),
        price: asFiniteNumber(row.price, 'price'),
        executedAt: row.executedAt,
        currency,
      };
    });

    return {
      account: {
        broker: 'toss',
        connected: true,
        readOnly: true,
        accountMask: mask,
        credentialRefs: TOSS_CREDENTIAL_REFS,
      },
      holdings,
      trades,
    };
  }

  return {
    readOnly: true,
    async readHoldingsAndTrades(options = {}): Promise<CombinedAccountsView> {
      const requested = options.brokers ? [...new Set(options.brokers)] : undefined;
      let targets: BrokerId[];
      if (requested && requested.length > 0) {
        targets = requested;
      } else {
        const [kisKey, tossKey] = await Promise.all([
          lookup('cred:kis.app_key'),
          lookup('cred:toss.client_id'),
        ]);
        targets = [];
        if (kisKey?.trim()) targets.push('kis');
        if (tossKey?.trim()) targets.push('toss');
      }
      if (targets.length === 0) {
        throw new Error('No connected Korea Investment or Toss accounts in local vault');
      }

      const accounts: ConnectedAccountSummary[] = [];
      const holdings: AccountHolding[] = [];
      const trades: AccountTrade[] = [];

      for (const broker of targets) {
        const data = broker === 'kis' ? await readKisAccount() : await readTossAccount();
        accounts.push(data.account);
        holdings.push(...data.holdings);
        trades.push(...data.trades);
      }

      holdings.sort((a, b) => a.broker.localeCompare(b.broker) || a.symbol.localeCompare(b.symbol));
      trades.sort((a, b) => Date.parse(b.executedAt) - Date.parse(a.executedAt) || a.broker.localeCompare(b.broker) || a.tradeId.localeCompare(b.tradeId));

      const totalsByCurrency: Record<string, { marketValue: number; unrealizedPnl: number }> = {};
      for (const h of holdings) {
        const cur = totalsByCurrency[h.currency] ?? { marketValue: 0, unrealizedPnl: 0 };
        totalsByCurrency[h.currency] = {
          marketValue: cur.marketValue + h.marketValue,
          unrealizedPnl: cur.unrealizedPnl + h.unrealizedPnl,
        };
      }

      const accountLabels = accounts.map((a) => `${a.broker.toUpperCase()} (${a.accountMask})`).join(', ');
      const totalSummary = Object.entries(totalsByCurrency)
        .map(([currency, tot]) => `${currency} ${tot.marketValue.toLocaleString('en-US')} (PnL ${tot.unrealizedPnl >= 0 ? '+' : ''}${tot.unrealizedPnl.toLocaleString('en-US')})`)
        .join('; ') || 'No holdings';
      const summaryText = `Read-only accounts [${accountLabels}]: ${holdings.length} holdings, ${trades.length} trades. Totals: ${totalSummary}.`;

      deps.log?.('finance.accounts.read', {
        brokers: accounts.map((a) => a.broker),
        holdingsCount: holdings.length,
        tradesCount: trades.length,
        readOnly: true,
      });

      return {
        readOnly: true,
        accounts,
        holdings,
        trades,
        totalsByCurrency,
        summaryText,
      };
    },
    placeOrder: refuseOrder,
    submitOrder: refuseOrder,
    executeOrder: refuseOrder,
    cancelOrder: refuseOrder,
  };
}
