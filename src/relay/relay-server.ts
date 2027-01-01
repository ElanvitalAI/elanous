import { COMMON_NAME, createOutsideCounter, NOT_OPEN, OUTSIDE_LINE_CAPABILITY, OUTSIDE_LINE_PATH, OUTSIDE_PAGE_ORIGIN, outsideHandle, outsideLimits, outsidePageFor, readOutsideSaid, roomForOutside, TOO_MANY, type OutsideLine } from "./outside-line.js";
import { DEVICE_LINES_MOST, DEVICE_TICKETS_CAPABILITY, offeredDeviceTicket, readDeviceTickets, useDeviceTicket, type DeviceTicket } from "./device-tickets.js";
import { visitorAddress } from "./published-sites.js";
import { enrollmentPolicy } from './enrollment-policy.js';
import capacityPolicy from '../../graphs/policies/relay-capacity.yaml';
import { handleVisitorPage } from './handle-visitor-page.js';
import { ARRIVAL_OUTDATED, ARRIVAL_PATH, arrivalAnswer, arrivalForComputer, arrivalInAddress, arrivalRefused, arrivalTicket } from './ticket-arrival.js';
import { OTP_RELAY_PATH } from "../browser-shared/otp-relay.js";
import { createBrowserOtpFeed } from "./browser-otp-feed.js";
import { isBareForwardedApiPath } from "./bare-surface.js";
import { createHmac, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { constantTimeTokenEqual } from "./member-service-token.js"; // (출처: #39104) 상수시간 대조
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import type { ServerWebSocket } from "bun";
import { debug } from "../debug/log.js";
import {
  challengeMessage,
  createPhoneChannel,
  MAX_FRAME_BYTES,
  serverIdFromPublicKey,
} from "./channel.js";
export { challengeMessage } from "./channel.js";
import {
  MAX_MUX_FRAME_BYTES,
  MuxDecoder,
  MuxEncoder,
  MuxStreamState,
} from "./mux.js";
import {
  buildPublicDispatchRoutes,
  type PublicDispatchRoute,
} from "./public-dispatch.js";
import { isAnonymousPublicAppRead } from "./public-app-read.js";
import { isBareStaticAssetRequest } from "./bare-static-path.js";
import {
  OverCapTransportGuard,
  type OverCapTransportDecision,
} from "./over-cap-transport-guard.js";
/** WEBCHAT-SESSION-HANDOFF — the member Nexus's derived web-chat session cookie (http-server.ts
 * WEBCHAT_SESSION_COOKIE_NAME · value `wcs_<uuid>`). Shape only; the member Nexus validates it. */
const WEBCHAT_SESSION_COOKIE =
  /(?:^|;\s*)__Secure-elanous_webchat_session=wcs_[0-9a-f-]{36}(?:;|$)/i;
import {
  validatedRelayPublicPolicySnapshot,
  type AutoPublicAppRegistration,
  type RelayPublicPolicySnapshot,
} from "./public-app-auto-registration.js";
import {
  createPublicAppVisitorWriteGate,
  validateVisitorWritePolicy,
  type PublicAppVisitorWritePolicy,
  type VisitorWriteLedger,
} from "./public-app-visitor-write.js";
import {
  ManagedHostEnrollmentRegistry,
  managedHostAttestationMessage,
  managedHostKeyProofMessage,
  type ManagedHostEnrollmentConfig,
  type ManagedHostEnrollmentErrorCode,
  type ManagedHostEnrollmentOutcome,
  type ManagedHostEnrollmentRequest,
  type ManagedHostRouteAttestationPayload,
} from "./managed-host-enrollment.js";
export {
  managedHostAttestationMessage,
  managedHostKeyProofMessage,
  type ManagedHostEnrollmentConfig,
  type ManagedHostEnrollmentErrorCode,
  type ManagedHostEnrollmentOutcome,
  type ManagedHostEnrollmentRequest,
  type ManagedHostRouteAttestationPayload,
};

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_CLIENTS_PER_SERVER = 8;
// Public HTTP requests are short-lived and must admit a 50-person audience burst.
// Keep the independent private WebSocket client limit at eight.
// Source: OP #92435 approves a bounded 64-slot public cap for KAIST-APP-SERVE-LOAD-50.
const MAX_PUBLIC_REQUESTS_PER_SERVER = 64;
// Per request: at most 1 MiB input plus a 256 KiB response-stream allowance.
// 128 global and 8 per member bound these allowances to 160 MiB and 10 MiB respectively.
const relayCapacity = capacityPolicy as unknown as { version: number; publicStreams: number; publicStreamsPerMember: number; publicFrameBytes: number;
  pausedIngressBytes: number; pausedIngressPerMember: number; legacyOutboundBytes: number; legacyOutboundPerMember: number;
  socketBufferBytes: number; sockets: number; socketsPerMember: number; hostBufferBytes: number; hostSlots: number; hostsPerMember: number; hostControlHeadroomBytes: number; wholeHostTimes: number };
if (relayCapacity.version !== 1 || ![relayCapacity.publicStreams, relayCapacity.publicStreamsPerMember, relayCapacity.publicFrameBytes,
  relayCapacity.pausedIngressBytes, relayCapacity.pausedIngressPerMember, relayCapacity.legacyOutboundBytes, relayCapacity.legacyOutboundPerMember,
  relayCapacity.socketBufferBytes, relayCapacity.sockets, relayCapacity.socketsPerMember, relayCapacity.hostBufferBytes,
  relayCapacity.hostSlots, relayCapacity.hostsPerMember, relayCapacity.hostControlHeadroomBytes, relayCapacity.wholeHostTimes].every(value => Number.isSafeInteger(value) && value > 0)
  || relayCapacity.socketBufferBytes < MAX_FRAME_BYTES || relayCapacity.hostControlHeadroomBytes >= relayCapacity.hostBufferBytes)
  throw new Error('invalid relay capacity policy');
const MAX_PACED_PUBLIC_STREAMS = relayCapacity.publicStreams;
const MAX_PACED_PUBLIC_STREAMS_PER_MEMBER = relayCapacity.publicStreamsPerMember;
const MAX_PACED_PUBLIC_FRAME_BYTES = relayCapacity.publicFrameBytes;
// Separate allowance for already-received client ciphertext while TCP is paused.
const MAX_PAUSED_INGRESS_BYTES = relayCapacity.pausedIngressBytes;
const MAX_PAUSED_INGRESS_PER_MEMBER = relayCapacity.pausedIngressPerMember;
const MAX_LEGACY_OUTBOUND_BYTES = relayCapacity.legacyOutboundBytes;
const MAX_LEGACY_OUTBOUND_PER_MEMBER = relayCapacity.legacyOutboundPerMember;
// A legacy encrypted frame cannot be split by the relay. Reserve one maximum
// frame per client while bounding the aggregate independently of host sockets.
const MAX_PACED_SOCKET_BUFFER = relayCapacity.socketBufferBytes;
const MAX_PACED_SOCKETS = relayCapacity.sockets;
const MAX_PACED_SOCKETS_PER_MEMBER = relayCapacity.socketsPerMember;
const MAX_PACED_HOST_BUFFER = relayCapacity.hostBufferBytes;
const MAX_PACED_HOST_SLOTS = relayCapacity.hostSlots;
const MAX_PACED_HOSTS_PER_MEMBER = relayCapacity.hostsPerMember;
const HOST_CONTROL_HEADROOM = relayCapacity.hostControlHeadroomBytes;
// Source: #36294 relay member gate; the cap covers the existing public burst,
// eight private clients and one host without unbounded Nexus introspection.
const MAX_MEMBER_CHECKS =
  MAX_PUBLIC_REQUESTS_PER_SERVER + MAX_CLIENTS_PER_SERVER + 1;
const BYTES_PER_SECOND = 1024 * 1024;
const BURST_BYTES = 2 * BYTES_PER_SECOND;
const PING_INTERVAL_MS = 30_000;
const DEAD_PEER_MS = 90_000;
const AUTH_TIMEOUT_MS = 10_000;

export type RelayTrafficCapConfig =
  | {
      readonly localizedRefusals?: true;
      readonly exemptListedOwners?: true;
      readonly pacedHostFrames?: true;
      readonly free: {
        readonly memberBytesPerMinute: number;
        readonly connectionBytesPerMinute: number;
        readonly monthBytes?: number;
        readonly slowBytesPerSecond?: number;
        readonly slowBurstBytes?: number;
        readonly slowDayBytes?: number;
        readonly slowestBytesPerSecond?: number;
      };
    }
  | { readonly mode: "measure-only" };

/** Bun.serve 최대 idleTimeout(초) — 기본 10초가 조용한 SSE 를 끊는다. */
export const RELAY_HTTP_IDLE_TIMEOUT_SECONDS = 255;

export type RelayTrafficDirection = "ingress" | "egress";
/** relay 정적 claim 한 건 — memberId 는 항상 인증 호스트의 소유 회원. */
export interface HandleClaim {
  readonly handle: string;
  readonly memberId: string;
}

export interface RelayTrafficUsage {
  readonly minute: number;
  readonly ingressBytes: number;
  readonly egressBytes: number;
}
export interface RelayTrafficStore {
  combinedMonthUsage?(memberId: string, month: string): number;
  slowDayUsage?(memberId: string, minute: number): number;
  slowDayLeaseRemaining?(memberId: string, minute: number): number | undefined;
  slowDayLocalOnly?(memberId?: string): boolean;
  prepareUsage?(memberId: string, minute: number, slowDayLimit?: number, neededBytes?: number): boolean;
  claimNear?(memberId: string, month: string): boolean;
  stageNear?(memberId: string, month: string): boolean;
  useNonblockingWrites?(): void;
  read(
    memberId: string,
    minute: number,
  ): { readonly ingressBytes: number; readonly egressBytes: number };
  /** Atomically compare the persisted member total with the cap, then add accepted bytes. */
  charge(
    event: {
      readonly memberId: string;
      readonly connectionId: string;
      readonly minute: number;
      readonly direction: RelayTrafficDirection;
      readonly bytes: number;
      readonly trafficClass?: "text" | "bulk";
      /** Count accepted bytes toward the Korean day spent in monthly slow mode. */
      readonly monthlySlow?: boolean;
    },
    memberLimit?: number,
    connectionLimit?: number,
    textLimit?: number,
  ): {
    readonly status: "allowed" | "limited";
    readonly usage: {
      readonly ingressBytes: number;
      readonly egressBytes: number;
    };
  };
  close?(): void;
}

export interface RelayCustomDomainRoute {
  readonly app: string;
  readonly user: string;
  /** Set only after TXT ownership proof and CNAME target have been observed. */
  readonly ownershipVerified: boolean;
  /** The TLS edge must have an active certificate before requests are routed. */
  readonly certificateReady: boolean;
}

/** Owner-controlled opt-in file for the single pinned public user. */
export function loadRelayPublicListing(path: string): ReadonlySet<string> {
  if (
    typeof constants.O_NOFOLLOW !== "number" ||
    typeof constants.O_NONBLOCK !== "number"
  ) {
    throw new Error("relay public listing safe open is unavailable");
  }
  // Source: POSIX nonblocking open prevents a swapped FIFO from hanging relay startup before fstat.
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let raw: string;
  try {
    const stat = fstatSync(fd);
    // Source: loadRelayTrafficCap owner-only file policy; POSIX mode 0600 keeps app selection private until published.
    if (
      !stat.isFile() ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new Error(
        "relay public listing config must be owner-only regular file",
      );
    raw = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).join() !== "apps" ||
    !Array.isArray((parsed as { apps?: unknown }).apps) ||
    !(parsed as { apps: unknown[] }).apps.every(
      (app) => typeof app === "string",
    )
  ) {
    throw new Error("invalid relay public listing config");
  }
  const apps = (parsed as { apps: string[] }).apps;
  if (new Set(apps).size !== apps.length)
    throw new Error("duplicate public listing app id");
  return new Set(apps);
}

/** Owner-only projection of domains whose DNS ownership and TLS certificate are already verified. */
export function loadRelayCustomDomainRoutes(
  path: string,
): ReadonlyMap<string, RelayCustomDomainRoute> {
  if (
    typeof constants.O_NOFOLLOW !== "number" ||
    typeof constants.O_NONBLOCK !== "number"
  ) {
    throw new Error("relay custom domain safe open is unavailable");
  }
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let raw: string;
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())
    ) {
      throw new Error(
        "relay custom domain config must be owner-only regular file",
      );
    }
    raw = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.keys(parsed).join() !== "domains" ||
    !Array.isArray((parsed as { domains?: unknown }).domains)
  )
    throw new Error("invalid relay custom domain config");
  const routes = new Map<string, RelayCustomDomainRoute>();
  for (const entry of (parsed as { domains: unknown[] }).domains) {
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      Object.keys(entry).sort().join() !==
        "app,certificateReady,hostname,ownershipVerified,user"
    ) {
      throw new Error("invalid relay custom domain route entry");
    }
    const route = entry as RelayCustomDomainRoute & { hostname: string };
    if (
      typeof route.hostname !== "string" ||
      typeof route.app !== "string" ||
      typeof route.user !== "string" ||
      route.ownershipVerified !== true ||
      route.certificateReady !== true
    )
      throw new Error("custom domain route is not verified");
    const hostname = route.hostname.trim().toLowerCase().replace(/\.$/, "");
    if (!hostname || routes.has(hostname))
      throw new Error("duplicate or invalid custom domain route");
    routes.set(hostname, {
      app: route.app,
      user: route.user,
      ownershipVerified: true,
      certificateReady: true,
    });
  }
  return routes;
}

export function loadRelayTrafficCap(path: string): RelayTrafficCapConfig {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (stat.mode & 0o077) !== 0 ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error("relay traffic cap config must be owner-only regular file");
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid relay traffic cap config");
  }
  if (
    Object.keys(parsed).join() === "mode" &&
    (parsed as { mode?: unknown }).mode === "measure-only"
  ) {
    return { mode: "measure-only" };
  }
  const keys = Object.keys(parsed);
  if (!keys.includes("free") || keys.some(key => !["free", "localizedRefusals", "exemptListedOwners", "pacedHostFrames"].includes(key)))
    throw new Error("invalid relay traffic cap config");
  const flags = parsed as { localizedRefusals?: unknown; exemptListedOwners?: unknown; pacedHostFrames?: unknown };
  if ((keys.includes("localizedRefusals") && flags.localizedRefusals !== true) ||
      (keys.includes("exemptListedOwners") && flags.exemptListedOwners !== true) ||
      (keys.includes("pacedHostFrames") && flags.pacedHostFrames !== true))
    throw new Error("invalid relay traffic cap config");
  const free = (parsed as { free?: unknown }).free;
  if (
    !free ||
    typeof free !== "object" ||
    Array.isArray(free) ||
    Object.keys(free).some(key => !["connectionBytesPerMinute", "memberBytesPerMinute", "monthBytes", "slowBytesPerSecond", "slowBurstBytes", "slowDayBytes", "slowestBytesPerSecond"].includes(key))
  ) {
    throw new Error("invalid relay traffic cap config");
  }
  const rawFree = free as Record<string, unknown>;
  const monthKeys = ["monthBytes", "slowBytesPerSecond", "slowBurstBytes", "slowDayBytes", "slowestBytesPerSecond"] as const;
  const enabled = flags.pacedHostFrames === true || monthKeys.some(key => key in rawFree);
  const monthly = {
    monthBytes: 'monthBytes' in rawFree ? rawFree.monthBytes : enrollmentPolicy.freeMonthlyBytes,
    slowBytesPerSecond: 'slowBytesPerSecond' in rawFree ? rawFree.slowBytesPerSecond : enrollmentPolicy.freeSlowBytesPerSecond,
    slowBurstBytes: 'slowBurstBytes' in rawFree ? rawFree.slowBurstBytes : enrollmentPolicy.freeSlowBurstBytes,
    slowDayBytes: 'slowDayBytes' in rawFree ? rawFree.slowDayBytes : enrollmentPolicy.freeSlowDayBytes,
    slowestBytesPerSecond: 'slowestBytesPerSecond' in rawFree ? rawFree.slowestBytesPerSecond : enrollmentPolicy.freeSlowestBytesPerSecond,
  };
  const monthValid = enabled && monthKeys.every(key => typeof monthly[key] === "number" && Number.isSafeInteger(monthly[key]) && (monthly[key] as number) > 0)
    && (monthly.slowestBytesPerSecond as number) <= (monthly.slowBytesPerSecond as number);
  if (!monthValid) debug.log("relay.traffic", "month-limit-disabled", {});
  const config = {
    free: {
      memberBytesPerMinute: rawFree.memberBytesPerMinute as number,
      connectionBytesPerMinute: rawFree.connectionBytesPerMinute as number,
      ...(monthValid ? monthly as Record<typeof monthKeys[number], number> : {}),
    },
    ...(flags.localizedRefusals === true ? { localizedRefusals: true as const } : {}),
    ...(flags.exemptListedOwners === true ? { exemptListedOwners: true as const } : {}),
    ...(flags.pacedHostFrames === true || monthValid ? { pacedHostFrames: true as const } : {}),
  };
  createRelayTrafficMeter(config);
  return config;
}

/** Fixed UTC minute windows; limit values come from operator config, never a public response. */
export function createRelayTrafficMeter(
  config: RelayTrafficCapConfig,
  now: () => number = Date.now,
  store?: RelayTrafficStore,
  failureTolerant = false,
  deferNear = false,
) {
  const limits = "free" in config ? config.free : undefined;
  const memberBytesPerMinute = limits?.memberBytesPerMinute;
  const connectionBytesPerMinute = limits?.connectionBytesPerMinute;
  const paced = "free" in config && config.pacedHostFrames === true;
  const textShare = paced && memberBytesPerMinute !== undefined ? Math.max(1, Math.floor(memberBytesPerMinute / 20)) : undefined;
  if (
    limits &&
    ![memberBytesPerMinute, connectionBytesPerMinute].every(
      (value) =>
        typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    )
  ) {
    throw new Error("invalid relay traffic cap config");
  }
  // A text share must fit at least one ordinary encrypted control frame.
  if (paced && (memberBytesPerMinute === undefined || memberBytesPerMinute < 5120 || connectionBytesPerMinute === undefined || connectionBytesPerMinute < 256))
    throw new Error("paced relay traffic limits are too small");
  if (
    !limits &&
    (!("mode" in config) || config.mode !== "measure-only" || !store)
  ) {
    throw new Error("measure-only relay traffic requires a ledger");
  }
  let minute = -1;
  const monthTiers = new Map<string, "free" | "unlimited">();
  type MonthlyState = { month: string; total: number; day: number; dayBytes: number; tokens: number; at: number; refreshed: number; slow: boolean };
  const monthly = new Map<string, MonthlyState>();
  const reservations = new Map<string, { memberId: string; connectionId: string; direction: RelayTrafficDirection; month: string; bytes: number; reserved: number; touched: number }>();
  const monthEnabled = !!(limits?.monthBytes && limits.slowBytesPerSecond && limits.slowBurstBytes && limits.slowDayBytes && limits.slowestBytesPerSecond && store?.combinedMonthUsage && store.slowDayUsage);
  if (failureTolerant || monthEnabled) store?.useNonblockingWrites?.();
  const deferredCharges = new Map<string, Parameters<RelayTrafficStore["charge"]>[0]>();
  let ledgerFailed = false;
  const lastNotice = new Map<string, string>();
  const noticeRetry = new Set<string>();
  let noticeFailureLogged = false;
  let noticeListener: ((memberId: string, state: "ok" | "near" | "slow", endsAt: string) => void) | undefined;
  const members = new Map<string, number>();
  const connections = new Map<string, number>();
  const textUsage = new Map<string, number>();
  const usage = new Map<
    string,
    { ingressBytes: number; egressBytes: number }
  >();
  const currentMinute = () => Math.floor(now() / 60_000);
  const rollWindow = () => {
    const current = currentMinute();
    if (current !== minute) {
      minute = current;
      members.clear();
      connections.clear();
      textUsage.clear();
      usage.clear();
    }
  };
  const publishStatus = (memberId: string, state: MonthlyState) => {
    const shifted = new Date(now() + 9 * 60 * 60_000);
    if (shifted.toISOString().slice(0, 7) !== state.month) return;
    const status = monthTiers.get(memberId) === "unlimited" ? "ok"
      : state.total >= limits!.monthBytes! ? "slow"
      : state.total >= limits!.monthBytes! * 0.8 ? "near" : "ok";
    const noticeKey = `${state.month}:${status}`;
    if (lastNotice.get(memberId) === noticeKey) return;
    let announce = true;
    let noticeRecorded = true;
    if (status === "near" && deferNear && store?.stageNear) {
      try { store.stageNear(memberId, state.month); announce = false; }
      catch { announce = false; noticeRecorded = false; }
    } else if (status === "near" && store?.claimNear) {
      try { announce = store.claimNear(memberId, state.month); }
      catch { announce = false; noticeRecorded = false; }
    }
    if (announce) {
      const endsAt = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - 9 * 60 * 60_000).toISOString();
      noticeListener?.(memberId, status, endsAt);
    }
    if (noticeRecorded) {
      noticeRetry.delete(memberId);
      if (noticeRetry.size === 0) noticeFailureLogged = false;
      lastNotice.set(memberId, noticeKey);
    } else {
      noticeRetry.add(memberId);
      if (!noticeFailureLogged) debug.log("relay.traffic", "notice-ledger-unavailable", {});
      noticeFailureLogged = true;
    }
  };
  return {
    flushDeferred(): void {
      if (!store || (deferredCharges.size === 0 && noticeRetry.size === 0)) return;
      try {
        const recovered = new Set<string>();
        for (const [key, deferred] of deferredCharges) {
          store.charge(deferred);
          deferredCharges.delete(key);
          recovered.add(deferred.memberId);
        }
        ledgerFailed = false;
        for (const memberId of new Set([...recovered, ...noticeRetry])) {
          const state = monthly.get(memberId);
          if (state) publishStatus(memberId, state);
        }
      } catch {
        if (!ledgerFailed) debug.log("relay.traffic", "ledger-unavailable", {});
        ledgerFailed = true;
      }
    },
    onNotice(listener: (memberId: string, state: "ok" | "near" | "slow", endsAt: string) => void): void {
      noticeListener = listener;
    },
    deliverClaimedNear(memberId: string, monthKey: string): void {
      const shifted = new Date(now() + 9 * 60 * 60_000);
      if (shifted.toISOString().slice(0, 7) !== monthKey) return;
      const endsAt = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - 9 * 60 * 60_000).toISOString();
      noticeListener?.(memberId, "near", endsAt);
      const state = monthly.get(memberId);
      if (monthTiers.get(memberId) === "unlimited") noticeListener?.(memberId, "ok", endsAt);
      else if (state && limits?.monthBytes && state.total >= limits.monthBytes) noticeListener?.(memberId, "slow", endsAt);
    },
    /** The end of the slow state, for a computer that connects while its member is already in it. */
    slowUntil(memberId: string): string | undefined {
      if (!monthEnabled || monthTiers.get(memberId) === "unlimited") return undefined;
      const shifted = new Date(now() + 9 * 60 * 60_000);
      try {
        if (store!.combinedMonthUsage!(memberId, shifted.toISOString().slice(0, 7)) < limits!.monthBytes!) return undefined;
      } catch { return undefined; } // An unreadable ledger never tells a person that the limit is reached.
      return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - 9 * 60 * 60_000).toISOString();
    },
    setMonthLimit(memberId: string, tier: "free" | "unlimited"): void {
      monthTiers.set(memberId, tier);
    },
    charge(
      memberId: string | null | undefined,
      connectionId: string,
      bytes: number,
      direction: RelayTrafficDirection = "ingress",
      trafficClass: "text" | "bulk" = "bulk",
    ): "allowed" | "limited" | "member-required" | "ledger-unavailable" {
      if (!memberId) return "member-required";
      if (
        !connectionId ||
        !Number.isSafeInteger(bytes) ||
        bytes < 0 ||
        !["ingress", "egress"].includes(direction) ||
        !["text", "bulk"].includes(trafficClass)
      ) {
        throw new Error("invalid relay traffic measurement");
      }
      rollWindow();
      if (monthEnabled && bytes > 0 && monthTiers.get(memberId) !== "unlimited" && store?.prepareUsage?.(memberId, minute) === false) return "limited";
      const current = now();
      const shifted = new Date(current + 9 * 60 * 60_000);
      const monthKey = shifted.toISOString().slice(0, 7);
      const day = Math.floor((current + 9 * 60 * 60_000) / 86_400_000);
      let state = monthly.get(memberId);
      if (monthEnabled && (!state || state.month !== monthKey)) {
        try {
          state = { month: monthKey, total: store!.combinedMonthUsage!(memberId, monthKey), day,
            dayBytes: store!.slowDayUsage!(memberId, minute), tokens: limits!.slowBurstBytes!, at: current, refreshed: current, slow: false };
          monthly.set(memberId, state);
        } catch { state = undefined; }
      }
      if (monthEnabled && state) {
        if (state.day !== day) {
          try { state.dayBytes = store!.slowDayUsage!(memberId, minute); state.day = day; state.at = current; state.tokens = Math.min(state.tokens, limits!.slowBurstBytes!); }
          catch { /* Retain the last known daily total until the ledger recovers. */ }
        } else {
          try {
            const storedDayBytes = store!.slowDayUsage!(memberId, minute);
            if (store!.slowDayLocalOnly?.(memberId)) {
              let deferredDayBytes = 0;
              for (const event of deferredCharges.values()) {
                if (event.memberId === memberId && event.monthlySlow && Math.floor((event.minute + 9 * 60) / 1440) === day)
                  deferredDayBytes += event.bytes;
              }
              state.dayBytes = storedDayBytes + deferredDayBytes;
            } else state.dayBytes = Math.max(state.dayBytes, storedDayBytes);
          } catch { /* Retain the last known daily total until the ledger recovers. */ }
        }
        if (current - state.refreshed >= 1000) {
          try { state.total = Math.max(state.total, store!.combinedMonthUsage!(memberId, monthKey)); state.refreshed = current; }
          catch { /* Retain the last known monthly total until the ledger recovers. */ }
        }
      }
      const monthlySlow = !!(monthEnabled && state && state.total >= limits!.monthBytes! && monthTiers.get(memberId) !== "unlimited");
      if (state && state.slow !== monthlySlow) {
        state.slow = monthlySlow;
        state.tokens = limits!.slowBurstBytes!;
        state.at = current;
      }
      const reservationKey = JSON.stringify([memberId, connectionId, direction]);
      let reservation = reservations.get(reservationKey);
      if (reservation && (!monthlySlow || reservation.month !== monthKey || reservation.bytes !== bytes || Date.now() - reservation.touched > 5000)) {
        reservations.delete(reservationKey);
        reservation = undefined;
      }
      if (monthlySlow && state) {
        if (bytes > 0 && monthTiers.get(memberId) !== "unlimited" && state.dayBytes < limits!.slowDayBytes! &&
            store?.prepareUsage?.(memberId, minute, limits!.slowDayBytes!, bytes) === false) {
          return "limited";
        }
        const leaseRemaining = store?.slowDayLeaseRemaining?.(memberId, minute);
        const effectiveDayBytes = leaseRemaining !== undefined && leaseRemaining < bytes
          ? Math.max(state.dayBytes, limits!.slowDayBytes!)
          : state.dayBytes;
        const rate = effectiveDayBytes >= limits!.slowDayBytes! ? limits!.slowestBytesPerSecond! : limits!.slowBytesPerSecond!;
        state.tokens = Math.min(limits!.slowBurstBytes!, state.tokens + Math.max(0, current - state.at) * rate / 1000);
        state.at = current;
        if (bytes > limits!.slowBurstBytes!) {
          reservation ??= { memberId, connectionId, direction, month: monthKey, bytes, reserved: 0, touched: Date.now() };
          const contribution = Math.min(state.tokens, bytes - reservation.reserved);
          reservation.reserved += contribution;
          reservation.touched = Date.now();
          state.tokens -= contribution;
          reservations.set(reservationKey, reservation);
          if (reservation.reserved < bytes) return "limited";
        } else if (state.tokens < bytes) return "limited";
      }
      const connectionTotal = connections.get(connectionId) ?? 0;
      if (
        connectionBytesPerMinute !== undefined &&
        connectionTotal + bytes > connectionBytesPerMinute
      )
        return "limited";
      const effectiveMemberLimit = !monthlySlow && textShare !== undefined && trafficClass === "bulk" && memberBytesPerMinute !== undefined
        ? Math.max(1, memberBytesPerMinute - textShare) : memberBytesPerMinute;
      if (store) {
        let result: ReturnType<RelayTrafficStore["charge"]>;
        const event = { memberId, connectionId, minute, direction, bytes, ...(!monthlySlow && textShare !== undefined ? { trafficClass } : {}), ...(monthlySlow ? { monthlySlow: true } : {}) };
        try {
          // Replay accumulated charges before accepting fresh data after a transient ledger failure.
          for (const [key, deferred] of deferredCharges) {
            store.charge(deferred);
            deferredCharges.delete(key);
          }
          result = store.charge(
            event,
            effectiveMemberLimit,
            connectionBytesPerMinute,
            !monthlySlow && trafficClass === "text" ? textShare : undefined,
          );
          ledgerFailed = false;
        } catch {
          if (!failureTolerant && !monthEnabled) return "ledger-unavailable";
          if (!ledgerFailed) debug.log("relay.traffic", "ledger-unavailable", {});
          ledgerFailed = true;
          const key = JSON.stringify([memberId, connectionId, minute, direction, monthlySlow]);
          const previous = deferredCharges.get(key);
          deferredCharges.set(key, previous ? { ...previous, bytes: previous.bytes + bytes } : event);
          const prior = usage.get(memberId) ?? { ingressBytes: 0, egressBytes: 0 };
          result = { status: "allowed", usage: {
            ingressBytes: prior.ingressBytes + (direction === "ingress" ? bytes : 0),
            egressBytes: prior.egressBytes + (direction === "egress" ? bytes : 0),
          } };
        }
        if (result.status === "limited") return "limited";
        usage.set(memberId, { ...result.usage });
      } else {
        const memberTotal = members.get(memberId) ?? 0;
        if (
          (effectiveMemberLimit !== undefined && memberTotal + bytes > effectiveMemberLimit) ||
          (trafficClass === "text" && textShare !== undefined && (textUsage.get(memberId) ?? 0) + bytes > textShare)
        )
          return "limited";
        if (trafficClass === "text" && textShare !== undefined) textUsage.set(memberId, (textUsage.get(memberId) ?? 0) + bytes);
        members.set(memberId, memberTotal + bytes);
        const currentUsage = usage.get(memberId) ?? {
          ingressBytes: 0,
          egressBytes: 0,
        };
        currentUsage[
          direction === "ingress" ? "ingressBytes" : "egressBytes"
        ] += bytes;
        usage.set(memberId, currentUsage);
      }
      if (state) {
        state.total += bytes;
        if (monthlySlow) {
          if (reservation) reservations.delete(reservationKey);
          else state.tokens -= bytes;
          state.dayBytes += bytes;
        }
        publishStatus(memberId, state);
      }
      connections.set(connectionId, connectionTotal + bytes);
      return "allowed";
    },
    usage(memberId: string): RelayTrafficUsage {
      rollWindow();
      const value = store?.read(memberId, minute) ?? usage.get(memberId);
      return {
        minute,
        ingressBytes: value?.ingressBytes ?? 0,
        egressBytes: value?.egressBytes ?? 0,
      };
    },
    forgetConnection(connectionId: string): void {
      connections.delete(connectionId);
      for (const [key, value] of reservations) if (value.connectionId === connectionId) reservations.delete(key);
    },
  };
}

type FrameCredit = { bytes: number; minute: number; trafficClass: "text" | "bulk"; requestId: string };
export type SocketData = {
  role: "host" | "client";
  serverId: string;
  clientId?: number;
  inboundCredit?: FrameCredit;
  inboundWait?: { frames: Array<{ bytes: Uint8Array; credit?: FrameCredit }>; bytes: number; startedAt: number; paused?: boolean; timer?: ReturnType<typeof setTimeout> };
  outboundWait?: { host: Socket; frames: Array<{ bytes: Uint8Array; credit?: FrameCredit }>; bytes: number; startedAt: number; timer?: ReturnType<typeof setTimeout> };
  challenge?: string;
  authenticated: boolean;
  lastSeen: number;
  tokens: number;
  refillAt: number;
  memberId?: string;
  pacedHostSlot?: boolean;
  pacedSocketSlot?: boolean;
  preferKorean?: boolean;
  /** (출처: #39104) 회원 서버 서비스 자격(ems_)으로 승인된 연결 — 핀 읽기 게이트만 읽는다. */
  memberService?: boolean;
  /** (출처: #106092) ⓑ — 정책 member-service 결속 키로 온 연결(ems_ 서비스 자격 필수). */
  memberServiceBound?: boolean;
  /** Came with a ticket: one of the person's small devices, never the person. */
  device?: "admitted" | "refused";
  /** A browser that wants to see its owner's terminals: never a member, never the request road (outside-line.ts). */
  outside?: OutsideLine;
  connectionId: string;
  authTimer?: ReturnType<typeof setTimeout>;
};
type Socket = ServerWebSocket<SocketData>;

// (출처: #39104) 회원 서버 역할 서비스 토큰(ems_) 자격 증명 — WS 업그레이드
// 프로토콜 목록에서만 운반된다. 공개 HTTP 회원 경로(memberAuthorized)에는
// 효력이 없다: 서비스 자격은 host 연결 심사일 뿐이고 «아무 회원의 핸들 핀
// 불리언 읽기» 외 권한은 0이다(쓰기 포함).
const memberServiceCredential = (req: Request): string | undefined =>
  req.headers
    .get("sec-websocket-protocol")
    ?.split(",")
    .map((value) => value.trim())
    .find((value) => /^ems_[A-Za-z0-9_-]+$/.test(value));
type PublicResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
  /**
   * 출처: #39009 — true 면 `body` 는 빈 헤더-only scaffold 이고 실제 바디는
   * 뒤따르는 `{chunk:"<base64>"}` 데이터 프레임으로 흘러온다(SSE 스트리밍).
   */
  stream?: boolean;
};
const publicNotFound = () =>
  new Response("Not Found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/**
 * WEBCHAT-401-LOGIN-PAGE — bare 핸들 호스트(회원 webchat 원점)에서 세션 없는
 * «문서 요청»(GET + Accept: text/html)에 내려 줄 로그인 안내 본문. 401 상태·
 * 쿠키·리다이렉트는 그대로 두고 401 본문 렌더만 교체한다(데모 빈 화면 RED 수리).
 */
const BARE_WEBCHAT_LOGIN_GUIDE_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>엘라누스 회원 로그인</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f4f9f6;color:#192e35;font:16px/1.6 system-ui,-apple-system,sans-serif}main{max-width:560px;margin:clamp(32px,10vh,100px) auto;padding:32px;border:1px solid #d9e4e2;border-radius:20px;background:white}h1{font-size:clamp(24px,5vw,32px);line-height:1.3}p{color:#526971}.brand{font-weight:750;color:#087866}.action{display:inline-block;margin-top:12px;padding:12px 18px;border-radius:10px;background:#087866;color:white;text-decoration:none;font-weight:700}.action:focus-visible{outline:3px solid #095bdb;outline-offset:3px}@media(max-width:600px){main{margin:24px 16px;padding:24px}}</style>
</head>
<body>
<main>
  <span class="brand">elanous</span>
  <h1>엘라누스 회원 로그인 → 내 엘라누스에서 웹채팅 열기</h1>
  <p>이 핸들 주소는 회원 로그인 후 이용할 수 있습니다.</p>
  <p>회원 페이지에서 로그인한 뒤 내 계정의 ‘웹채팅 시작’을 눌러 주세요. 연결이 준비되지 않았다면 내 계정에서 다음 단계를 확인할 수 있어요.</p>
  <a class="action" href="https://elanous.ai/members/">엘라누스 회원 로그인</a>
</main>
</body>
</html>`;
const isBareWebchatDocumentRequest = (request: Request) =>
  request.method === "GET" &&
  (request.headers.get("accept") ?? "").includes("text/html");
/** Localized refusal is opt-in; older traffic-cap files retain their previous responses. */
export function relayTrafficRefusal(accept: string | null, acceptLanguage: string | null): Response {
  const preferences = (acceptLanguage ?? "").split(",").map((entry, order) => {
    const [tag, ...parameters] = entry.trim().toLowerCase().split(";");
    const quality = parameters.find((parameter) => parameter.trim().startsWith("q="));
    const q = quality === undefined ? 1 : Number(quality.trim().slice(2));
    return { tag, q: Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0, order };
  }).filter(({ tag, q }) => q > 0 && /^(ko|en)(-|$)/.test(tag ?? ""))
    .sort((a, b) => b.q - a.q || a.order - b.order);
  const korean = preferences[0]?.tag?.split("-")[0] === "ko";
  const sentence = korean
    ? "지금은 전송량이 많아 잠시 뒤에 이어집니다. 1분 뒤 다시 열어 주세요."
    : "A lot of data is moving right now. Please open this again in a minute.";
  const html = (accept ?? "").split(",").some((entry) => {
    const [mediaType, ...parameters] = entry.trim().toLowerCase().split(";");
    if (mediaType?.trim() !== "text/html") return false;
    const quality = parameters.find((parameter) => parameter.trim().startsWith("q="));
    if (quality === undefined) return true;
    const q = Number(quality.trim().slice(2));
    return Number.isFinite(q) && q > 0 && q <= 1;
  });
  return new Response(html ? `<!doctype html><html lang="${korean ? "ko" : "en"}"><meta charset="utf-8"><title>Traffic</title><p>${sentence}</p></html>` : JSON.stringify({ message: sentence }), {
    status: 429,
    headers: { "content-type": html ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
      "content-language": korean ? "ko" : "en", "retry-after": "60", "cache-control": "no-store", "vary": "Accept, Accept-Language" },
  });
}

type PublicRequest = {
  channel: import("./channel.js").EncryptedChannel;
  decoder: MuxDecoder;
  resolve: (response: Response) => void;
  timer: ReturnType<typeof setTimeout>;
  touchTimeout?: () => void;
  publicHost: string;
  internalHost: string;
  memberId?: string;
  connectionId: string;
  releaseSlot: () => void;
  trafficRefusal: () => Response;
  cancelStream: () => void;
  pacedPublic: boolean;
  outboundWait?: { host: Socket; serverId: string; clientId: number; frames: Array<{ bytes: Uint8Array; credit?: FrameCredit }>; bytes: number; startedAt: number; timer?: ReturnType<typeof setTimeout> };
  response?: PublicResponse;
  /**
   * 출처: #39009 — 스트리밍 scaffold Response 의 바디 컨트롤러. `stream:true`
   * envelope 프레임에서 채워지고, `{chunk}` 프레임으로 append 하다가 close
   * 프레임에서 EOF 를 낸다.
   */
  streamController?: ReadableStreamDefaultController<Uint8Array>;
};
type AppKillSwitch = Pick<
  ReturnType<typeof import("./app-kill-switch.js").createAppKillSwitch>,
  "applyIncident" | "isDown" | "close"
>;
type Room = {
  host?: Socket;
  hostPublicKey?: Uint8Array;
  /**
   * (출처: #39104) ⓑ1 수리 — 서비스 자격(ems_) 연결 목록. 호스트 슬롯
   * (host)과 분리되어 duplicate-host 검사·퇴거 대상이 아니고
   * hostPublicKey 도 쓸 수 없다(«핀 읽기 질의» 전용).
   */
  services: Set<Socket>;
  clients: Map<number, Socket>;
  /** Named by this room's connected host, gone with it. In memory only. */
  deviceTickets?: Map<string, DeviceTicket>;
  /** The connected computer said that its owner switched the door for terminals on. Gone with it. */
  outsideDoor?: boolean;
  publicRequests: Map<number, PublicRequest>;
  /** At most one charged frame per live client; no ciphertext is buffered here. */
  hostFrameCredits: Map<number, { bytes: number; minute: number; trafficClass: "text" | "bulk"; requestId: string }>;
  publicSlots: number;
  nextId: number;
  bytes: number;
  failures: Record<string, number>;
};

export interface RelayServerOptions {
  port?: number;
  hostname?: string;
  /** Ed25519 signing public keys (base64url raw 32 bytes), pinned by X25519-derived serverId. */
  trustedHostKeys?: ReadonlyMap<string, string>;
  /** Rollout switch. Existing relay behavior remains active until enabled. */
  memberRequired?: boolean;
  /** Admit a person's small devices by tickets their own computer names (device-tickets.ts). Off unless asked for. */
  deviceTickets?: boolean;
  /** Carry lines of browsers to computers whose owner opened their terminals to the outside (outside-line.ts). Off unless asked for. */
  outsideLines?: boolean;
  /** This relay serves one company's own address and nobody's member: every request of `<publicUserId>.<publicDomain>` goes to that one computer as it is.
   * `terminals`: the computer that answers the lines of outside-line.ts there, when it is another one. */
  wholeHost?: { readonly terminals?: string };
  /** Server IDs are pinned to the owning Nexus member, independent of caller claims. */
  hostOwnerMemberIds?: ReadonlyMap<string, string>;
  /** (출처: #106092) ⓑ — 정책 member-service 결속 키 집합(선택). 등재
   * serverId 는 owner 없이 유효(회원 서버 역할)하며 ems_ 없는 연결은
   * fail-closed(비-WS 403 · WS 4401). */
  memberServiceServerIds?: ReadonlySet<string>;
  /** Introspects relay.connect on every connection, so expiry and revocation take effect. */
  validateMemberToken?: (
    token: string,
    serverId: string,
  ) => Promise<{ memberId: string; monthLimit?: "free" | "unlimited" } | null>;
  /** A fresh authority check, used before updating a handle pin. */
  verifyCurrentHandle?: (token: string, serverId: string, handle: string) => Promise<boolean>;
  readCurrentHandle?: (token: string, serverId: string) => Promise<string | null>;
  /**
   * (출처: #39104) 회원 서버 역할 서비스 토큰(ems_ 접두 단일 시크릿). 회전은
   * env(ELANOUS_RELAY_MEMBER_SERVICE_TOKEN) 또는 0600 권한 파일
   * (ELANOUS_RELAY_MEMBER_SERVICE_TOKEN_FILE)로 한다. 이 자격은 «아무 회원의
   * 핸들 핀 여부 불리언 읽기»만 허용하고 public-handle-pin 쓰기는 전부
   * 거부된다(쓰기는 emt_ 소유자 대조만 지난다).
   */
  memberServiceToken?: string;
  /** Operator-provided private free-tier limits. The server never returns these values. */
  trafficCap?: RelayTrafficCapConfig;
  /** Optional synchronous private usage store; read/write failure rejects the measured frame. */
  trafficStore?: RelayTrafficStore;
  /** Coordinate the near notice through idempotent service reports when configured. */
  globalNearCoordination?: boolean;
  /** @internal Deterministic clock for traffic-window simulations. */
  trafficNowForTesting?: () => number;
  /** APP-TRAFFIC-CAP-TRANSPORT-FU — transport-level drop guard for repeated over-cap 429s. */
  overCapTransportGuard?: OverCapTransportGuard;
  /** Optional observer invoked whenever a request is dropped at transport level before app-host forwarding. */
  onOverCapTransportDrop?: (decision: OverCapTransportDecision) => void;
  /** Durable app stop ledger used by the public report route and request gate. */
  appKillSwitch?: Pick<AppKillSwitch, "applyIncident" | "isDown"> &
    Partial<Pick<AppKillSwitch, "close">>;
  /** Apps whose owner explicitly opted in to public search; the default is empty. */
  publicListedApps?: ReadonlySet<string>;
  /** Pages members published: asked of the member server, so they open while the member's computer is off. */
  publishedSites?: (req: Request, site: { user: string; app: string }, visitor: string) => Promise<Response>;
  /** Explicit user/app pairs allowed anonymous GET/HEAD; absent means private. */
  publicReadableApps?: ReadonlySet<string>;
  /** Dynamic public read expiry checked on each request, independent of reload health. */
  publicReadExpiresAt?: ReadonlyMap<string, number>;
  /** Authenticated existing host only; server-owned store verifies the pinned route. */
  autoAppRegistration?: {
    register(
      serverId: string,
      ownerId: string,
      input: AutoPublicAppRegistration,
    ): void | Promise<void>;
    unregister(
      serverId: string,
      ownerId: string,
      input: Pick<
        AutoPublicAppRegistration,
        "user" | "app" | "deploymentId" | "grantId"
      >,
    ): void | Promise<void>;
    pinHandle?(
      serverId: string,
      ownerId: string,
      input: { user: string; memberId: string },
    ): void | Promise<void>;
    pinVerifiedHandle?(serverId: string, ownerId: string, input: { user: string; memberId: string }): void | Promise<void>;
    /** OP #105017 ⓐ① — 인증된 «핀 읽기» 질의: 살아 있는 핀 여부만 불리언으로 답한다(다른 값 노출 없음). */
    queryHandlePin?(
      serverId: string,
      ownerId: string,
      input: { user: string; memberId: string },
    ): boolean | Promise<boolean>;
    /** WEBCHAT-PIN-RESTORE — 인증 호스트 소유 회원의 정적 claim 핸들 목록(재시작 재핀 원천 · 읽기 전용). */
    queryHandleClaims?(
      serverId: string,
      ownerId: string,
    ): HandleClaim[] | Promise<HandleClaim[]>;
    /** (출처: #39104) 회원 서버 서비스 자격 «핀 읽기» — 연결 소유자가 아닌 회원의 살아 있는 핀도 불리언으로 답한다(쓰기 경로 없음). */
    queryHandlePinByMember?(input: {
      user: string;
      memberId: string;
    }): boolean | Promise<boolean>;
  };
  /** Separate expiring app/path POST opt-in; never extends member or control authority. */
  publicVisitorWritePolicies?: readonly PublicAppVisitorWritePolicy[];
  /** Durable replay/rate store, required whenever visitor writes are enabled. */
  publicVisitorWriteLedger?: VisitorWriteLedger;
  /** Opt in to the invited-app reverse proxy for exactly this public domain. */
  publicDomain?: "elanous.app" | "elanous.ai";
  /** Legacy single-user public host pin. */
  publicServerId?: string;
  /** Legacy single-user public label. */
  publicUserId?: string;
  /** Operator-pinned public labels for multiple authenticated Nexus hosts. */
  publicDispatchRoutes?: ReadonlyMap<string, PublicDispatchRoute>;
  /** Verified custom hostnames from the domain/certificate control plane; absent entries fail closed. */
  customDomainRoutes?: ReadonlyMap<string, RelayCustomDomainRoute>;
  /**
   * RELAY-MANAGED-HOST-ENROLLMENT (TC #75136): operator-pinned issuer keys that
   * dynamically enroll new host serverIds and owner<->app trial slots without
   * static trustedHostKeys registration, while preserving the relay challenge.
   */
  managedHostEnrollment?: ManagedHostEnrollmentConfig;
  /** @internal Short timeout for focused relay lifecycle tests. */
  publicRequestTimeoutMsForTesting?: number;
}

export function parsePublicAppHost(
  value: string,
  domain = "elanous.app",
): { app: string; user: string } | undefined {
  const hostname = value
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  const suffix = `.${domain.toLowerCase()}`;
  if (!hostname.endsWith(suffix)) return undefined;
  const label = hostname.slice(0, -suffix.length);
  if (!label || label.includes(".")) return undefined;
  const parts = label.split("--");
  if (parts.length !== 2) return undefined;
  const [app, user] = parts as [string, string];
  const valid = (part: string, max: number) =>
    part.length <= max &&
    !part.includes("--") &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part);
  if (
    !valid(app, 24) ||
    !valid(user, 20) ||
    user.length < 3 ||
    /-pr\d+$/.test(app)
  )
    return undefined;
  if (["www", "docs", "api", "admin", "relay", "mail"].includes(app))
    return undefined;
  return { app, user };
}

/** Public app URLs and the relay must use one configured user label. */
export function resolvePublicAppUserId(
  explicit?: string,
  environmentValue = process.env.ELANOUS_PUBLIC_APP_USER_ID,
): string | undefined {
  const shared = environmentValue?.trim();
  if (shared && explicit && shared !== explicit)
    throw new Error("--public-user-id must match ELANOUS_PUBLIC_APP_USER_ID");
  const userId = shared || explicit;
  if (
    userId !== undefined &&
    (userId.length < 3 ||
      userId.length > 20 ||
      userId.includes("--") ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(userId))
  ) {
    throw new Error(
      "ELANOUS_PUBLIC_APP_USER_ID must be a valid public app user label",
    );
  }
  return userId;
}

function responseFromPublicEnvelope(
  value: PublicResponse | undefined,
  publicHost: string,
  internalHost: string,
  // 출처: #39009 — 스트리밍 scaffold 의 바디 컨트롤러를 돌려받을 싱크.
  streamSink?: {
    streamController?: ReadableStreamDefaultController<Uint8Array>;
    pacedPublic?: boolean;
    cancelStream?: () => void;
  },
): Response {
  if (
    !value ||
    !Number.isInteger(value.status) ||
    value.status < 200 ||
    value.status > 599 ||
    typeof value.body !== "string" ||
    !/^(?:[A-Za-z0-9+/]*={0,2})$/.test(value.body)
  ) {
    return new Response("Bad gateway", { status: 502 });
  }
  const connectionTokens = new Set(
    (
      Object.entries(value.headers).find(
        ([name]) => name.toLowerCase() === "connection",
      )?.[1] ?? ""
    )
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(token)),
  );
  const headers = new Headers();
  for (const [name, raw] of Object.entries(value.headers)) {
    const lower = name.toLowerCase();
    if (
      [
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        "content-length",
      ].includes(lower) ||
      connectionTokens.has(lower)
    )
      continue;
    if (lower === "set-cookie") {
      for (const cookie of raw.split(/,(?=[^;,]+=)/))
        headers.append("set-cookie", cookie.replace(/;\s*domain=[^;]*/gi, ""));
    } else if (
      lower === "x-nexus-app-origin" ||
      lower === "access-control-allow-origin"
    ) {
      headers.set(
        name,
        raw === `http://${internalHost}` ? `https://${publicHost}` : raw,
      );
    } else if (lower === "x-nexus-app-host") headers.set(name, publicHost);
    else if (lower === "location" || lower === "content-location") {
      try {
        const candidate = raw.trim();
        if (candidate.startsWith("//")) {
          const url = new URL(`http:${candidate}`);
          if (url.host.toLowerCase() === internalHost) {
            headers.set(
              name,
              `https://${publicHost}${url.pathname}${url.search}${url.hash}`,
            );
          } else headers.set(name, raw);
          continue;
        }
        const url = new URL(candidate);
        if (
          url.protocol === "http:" &&
          url.host.toLowerCase() === internalHost
        ) {
          url.protocol = "https:";
          url.host = publicHost;
          headers.set(name, url.toString());
        } else headers.set(name, raw);
      } catch {
        headers.set(name, raw);
      }
    } else headers.set(name, raw);
  }
  if (value.stream) {
    // 출처: #39009 — 헤더-only 스트리밍 scaffold: 바디는 지금 비어 있고
    // 뒤따르는 `{chunk:"<base64>"}` 데이터 프레임으로 채워진다. 컨트롤러는
    // streamSink 로 넘겨 조기 resolve 된 Response 가 계속 흐르게 한다.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (streamSink) streamSink.streamController = controller;
        else controller.close();
      },
      cancel() { streamSink?.cancelStream?.(); },
    }, streamSink?.pacedPublic ? { highWaterMark: 64 * 1024, size: (chunk?: Uint8Array) => chunk?.byteLength ?? 0 } : undefined);
    return new Response(body, { status: value.status, headers });
  }
  const body = Buffer.from(value.body, "base64");
  if (body.byteLength > MAX_MUX_FRAME_BYTES)
    return new Response("Response too large", { status: 502 });
  return new Response([204, 205, 304].includes(value.status) ? null : body, {
    status: value.status,
    headers,
  });
}

/** Load operator-provisioned pins, never keys claimed by connecting hosts. */
export function loadTrustedHostKeys(file: string): ReadonlyMap<string, string> {
  const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("invalid relay trusted host keys");
  const result = new Map<string, string>();
  for (const [id, key] of Object.entries(raw)) {
    if (
      !/^[a-f0-9]{64}$/.test(id) ||
      typeof key !== "string" ||
      !decodeKey(key)
    ) {
      throw new Error("invalid relay trusted host key entry");
    }
    result.set(id, key);
  }
  return result;
}

function decodeKey(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value
    ? decoded
    : undefined;
}

function encodeClientId(id: number, payload: Uint8Array): Uint8Array {
  const result = new Uint8Array(payload.length + 4);
  new DataView(result.buffer).setUint32(0, id, false);
  result.set(payload, 4);
  return result;
}

/** The relay never parses or logs encrypted channel payloads. Host binary frames carry a
 * four-byte big-endian clientId prefix; phone binary frames are raw ciphertext. */
export function startRelayServer(options: RelayServerOptions = {}) {
  const managedEnrollment = options.managedHostEnrollment
    ? new ManagedHostEnrollmentRegistry(options.managedHostEnrollment)
    : undefined;
  if (!options.trustedHostKeys?.size && !managedEnrollment)
    throw new Error("relay trusted host keys required");
  let trustedHostKeys = new Map(options.trustedHostKeys ?? []);
  let hostOwnerMemberIds = options.hostOwnerMemberIds
    ? new Map(options.hostOwnerMemberIds)
    : managedEnrollment
      ? new Map<string, string>()
      : undefined;
  // (출처: #106092) ⓑ — 정책 member-service 결속 집합(reload 시 원자 교체).
  let memberServiceServerIds = options.memberServiceServerIds
    ? new Set(options.memberServiceServerIds)
    : undefined;
  for (const [id, key] of trustedHostKeys) {
    if (!/^[a-f0-9]{64}$/.test(id) || !decodeKey(key))
      throw new Error("invalid relay trusted host key entry");
  }
  if (
    options.memberRequired &&
    (!options.validateMemberToken ||
      (trustedHostKeys.size > 0 &&
        (!options.hostOwnerMemberIds ||
          [...trustedHostKeys.keys()].some(
            (id) =>
              // (출처: #106092) ⓑ — 결속 서비스 키는 owner 없이 허용(회원 서버 역할).
              !options.hostOwnerMemberIds?.get(id) &&
              !options.memberServiceServerIds?.has(id),
          ))))
  ) {
    throw new Error(
      "relay member gate requires a token verifier and owner for every trusted host",
    );
  }
  if (options.trafficCap && !options.memberRequired)
    throw new Error("relay traffic cap requires member authentication");
  if (options.trafficCap && !options.trafficStore)
    throw new Error("relay traffic cap requires a durable traffic ledger");
  if (options.trafficStore && !options.trafficCap)
    throw new Error("relay traffic store requires traffic cap");
  const legacyMinutePacing = !!(options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames !== true);
  const monthlyPacing = !!(options.trafficCap && "free" in options.trafficCap && options.trafficCap.free.monthBytes);
  const trafficMeter = options.trafficCap
    ? createRelayTrafficMeter(
        options.trafficCap,
        options.trafficNowForTesting,
        options.trafficStore,
        monthlyPacing,
        options.globalNearCoordination === true,
      )
    : null;
  // Only the operator's static owner map grants this traffic exemption. Managed
  // enrollment is deliberately excluded; authentication remains unchanged.
  const exemptListedOwners = options.trafficCap && "free" in options.trafficCap && (options.trafficCap.exemptListedOwners === true || options.trafficCap.pacedHostFrames === true);
  let listedOwnerIds = new Set(hostOwnerMemberIds?.values());
  const ownerTrafficMeter = exemptListedOwners
    ? createRelayTrafficMeter({ mode: "measure-only" }, options.trafficNowForTesting, options.trafficStore, monthlyPacing)
    : null;
  // Retry volatile charges after a transient ledger failure even when traffic stops.
  const ledgerRetry = monthlyPacing ? setInterval(() => {
    trafficMeter?.flushDeferred();
    ownerTrafficMeter?.flushDeferred();
  }, 1000) : undefined;
  ledgerRetry?.unref();
  const meterFor = (memberId: string | null | undefined) =>
    memberId && ownerTrafficMeter && listedOwnerIds.has(memberId)
      ? ownerTrafficMeter : trafficMeter;
  const forgetTrafficConnection = (connectionId: string) => {
    trafficMeter?.forgetConnection(connectionId);
    ownerTrafficMeter?.forgetConnection(connectionId);
  };
  const multiUser = options.publicDispatchRoutes !== undefined;
  if (
    multiUser &&
    (!options.publicDomain ||
      options.publicServerId ||
      options.publicUserId ||
      !options.memberRequired ||
      (!options.hostOwnerMemberIds && !managedEnrollment))
  ) {
    throw new Error(
      "multi-user public dispatch requires a domain and member gate without a single-user pin",
    );
  }
  let publicRoutes = multiUser
    ? options.publicDispatchRoutes!.size === 0 && managedEnrollment
      ? new Map<string, PublicDispatchRoute>()
      : buildPublicDispatchRoutes(
          options.publicDispatchRoutes!,
          new Set(trustedHostKeys.keys()),
          hostOwnerMemberIds!,
        )
    : undefined;
  if (options.publicDomain !== undefined) {
    const hasLegacySingleUserPin =
      options.publicServerId !== undefined ||
      options.publicUserId !== undefined;
    if (
      !multiUser &&
      (!managedEnrollment || hasLegacySingleUserPin) &&
      (!options.publicServerId ||
        !trustedHostKeys.has(options.publicServerId) ||
        !options.publicUserId ||
        options.publicUserId.length < (options.wholeHost ? 2 : 3) ||
        options.publicUserId.length > 20 ||
        options.publicUserId.includes("--") ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(options.publicUserId))
    ) {
      throw new Error(
        "public relay requires a pinned publicServerId and valid publicUserId",
      );
    }
    if (
      options.hostname &&
      !["127.0.0.1", "::1", "localhost"].includes(options.hostname)
    ) {
      throw new Error(
        "public relay listener must stay loopback behind the TLS edge",
      );
    }
  } else if (
    options.publicServerId !== undefined ||
    options.publicUserId !== undefined ||
    multiUser
  ) {
    throw new Error("publicServerId and publicUserId require publicDomain");
  }
  if (options.wholeHost && (options.memberRequired || managedEnrollment || !options.publicServerId || !options.publicUserId || options.publicReadableApps?.size
    || (options.wholeHost.terminals !== undefined && !trustedHostKeys.has(options.wholeHost.terminals))))
    throw new Error("a relay for one whole address serves no members and names its one computer");
  const outsideCounter = createOutsideCounter();
  let publicReadableApps = new Set(options.publicReadableApps ?? []);
  let publicReadExpiresAt = new Map(options.publicReadExpiresAt ?? []);
  for (const key of publicReadableApps) {
    const [user, app, extra] = key.split("/");
    const parsed = parsePublicAppHost(
      `${app}--${user}.${options.publicDomain}`,
      options.publicDomain,
    );
    if (
      !options.publicDomain ||
      extra !== undefined ||
      !parsed ||
      parsed.user !== user ||
      parsed.app !== app ||
      !(publicRoutes?.has(user!) || user === options.publicUserId)
    )
      throw new Error("invalid public read binding");
  }
  let visitorPolicies = (options.publicVisitorWritePolicies ?? []).map(
    (policy) => validateVisitorWritePolicy(policy),
  );
  if (
    visitorPolicies.length &&
    (!options.memberRequired || !options.publicVisitorWriteLedger)
  ) {
    throw new Error(
      "visitor writes require pinned member hosts and a durable admission ledger",
    );
  }
  for (const policy of visitorPolicies) {
    const pinnedServer =
      publicRoutes?.get(policy.user)?.serverId ??
      (policy.user === options.publicUserId
        ? options.publicServerId
        : undefined);
    if (
      !publicReadableApps.has(policy.user + "/" + policy.app) ||
      policy.serverId !== pinnedServer
    ) {
      throw new Error("invalid visitor write binding");
    }
  }
  let visitorGate = visitorPolicies.length
    ? createPublicAppVisitorWriteGate(
        visitorPolicies,
        options.publicVisitorWriteLedger!,
      )
    : undefined;
  let activeVisitorChecks = 0;
  const publicListedApps = new Set(options.publicListedApps ?? []);
  if (publicListedApps.size && !options.publicDomain)
    throw new Error("public app listing requires public relay mode");
  if (publicListedApps.size && multiUser)
    throw new Error("multi-user public listing requires per-user opt-in");
  for (const app of publicListedApps) {
    if (
      parsePublicAppHost(
        `${app}--${options.publicUserId}.${options.publicDomain}`,
        options.publicDomain,
      )?.app !== app
    ) {
      throw new Error("invalid public listing app id");
    }
  }
  const customDomainRoutes = new Map<string, RelayCustomDomainRoute>();
  for (const [rawHostname, route] of options.customDomainRoutes ?? []) {
    const hostname = rawHostname.trim().toLowerCase().replace(/\.$/, "");
    if (
      !hostname ||
      hostname.includes(":") ||
      hostname.includes("/") ||
      hostname.includes("..") ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(hostname) ||
      (!!options.publicDomain &&
        !!parsePublicAppHost(hostname, options.publicDomain)) ||
      !options.publicDomain ||
      !(publicRoutes?.has(route.user) || route.user === options.publicUserId) ||
      !route.ownershipVerified ||
      !route.certificateReady ||
      parsePublicAppHost(
        `${route.app}--${route.user}.${options.publicDomain}`,
        options.publicDomain,
      )?.app !== route.app
    ) {
      throw new Error("invalid or unverified custom domain route");
    }
    if (customDomainRoutes.has(hostname))
      throw new Error("duplicate custom domain route");
    customDomainRoutes.set(hostname, { ...route });
  }
  const rooms = new Map<string, Room>();
  let pacedPublicStreams = 0;
  let pacedSockets = 0;
  let pacedHosts = 0;
  const pacedHostsByMember = new Map<string, number>();
  const pacedSocketsByMember = new Map<string, number>();
  let pausedIngressBytes = 0;
  let legacyOutboundBytes = 0;
  let peakLegacyOutboundBytes = 0;
  let peakLegacyOutboundPerMember = 0;
  const legacyOutboundByMember = new Map<string, number>();
  let retainedPublicBodyBytes = 0;
  let peakWaitingBytes = 0;
  const publicBodyBytesByMember = new Map<string, number>();
  const pausedIngressByMember = new Map<string, number>();
  const pacedPublicStreamsByMember = new Map<string, number>();
  const slowing = new Map<string, { clients: Map<string, number>; longestWaitMs: number }>();
  const streamWaitingBytes = (memberId: string): number => {
    let bytes = 0;
    for (const room of rooms.values()) {
      if (room.host?.data.memberId === memberId && room.host.data.pacedHostSlot && room.host.readyState === WebSocket.OPEN)
        bytes += room.host.getBufferedAmount();
      for (const client of room.clients.values())
        if (client.data.memberId === memberId && client.data.pacedSocketSlot && client.readyState === WebSocket.OPEN)
          bytes += client.getBufferedAmount();
    }
    for (const room of rooms.values()) for (const request of room.publicRequests.values()) {
      if (request.memberId === memberId && request.pacedPublic && request.streamController) {
        const desired = request.streamController.desiredSize;
        if (desired !== null) bytes += Math.max(0, 64 * 1024 - desired);
      }
    }
    return bytes + (pausedIngressByMember.get(memberId) ?? 0) + (legacyOutboundByMember.get(memberId) ?? 0) + (publicBodyBytesByMember.get(memberId) ?? 0);
  };
  const currentWaitingBytes = (): number => {
    let total = pausedIngressBytes + legacyOutboundBytes + retainedPublicBodyBytes;
    for (const room of rooms.values()) {
      if (room.host?.data.pacedHostSlot && room.host.readyState === WebSocket.OPEN) total += room.host.getBufferedAmount();
      for (const client of room.clients.values())
        if (client.data.pacedSocketSlot && client.readyState === WebSocket.OPEN) total += client.getBufferedAmount();
    }
    for (const room of rooms.values()) for (const request of room.publicRequests.values()) {
      if (request.pacedPublic && request.streamController) {
        const desired = request.streamController.desiredSize;
        if (desired !== null) total += Math.max(0, 64 * 1024 - desired);
      }
    }
    return total;
  };
  const observeWaitingPeak = () => { peakWaitingBytes = Math.max(peakWaitingBytes, currentWaitingBytes()); };
  const recordSlowWait = (memberId: string | undefined, key: string) => {
    if (!memberId) return;
    let entry = slowing.get(memberId);
    if (!entry) {
      entry = { clients: new Map(), longestWaitMs: 0 };
      slowing.set(memberId, entry);
      debug.log("relay.traffic", "slow-start", { memberId, waitingBytes: streamWaitingBytes(memberId), longestWaitMs: 0 });
    }
    if (!entry.clients.has(key)) entry.clients.set(key, Date.now());
  };
  const finishSlowWait = (memberId: string | undefined, key: string) => {
    if (!memberId) return;
    const entry = slowing.get(memberId);
    const started = entry?.clients.get(key);
    if (!entry || started === undefined) return;
    entry.longestWaitMs = Math.max(entry.longestWaitMs, Date.now() - started);
    entry.clients.delete(key);
    if (!entry.clients.size) {
      debug.log("relay.traffic", "slow-stop", { memberId, waitingBytes: streamWaitingBytes(memberId), longestWaitMs: entry.longestWaitMs });
      slowing.delete(memberId);
    }
  };
  // Without this door a computer that sends its token could never pin its address: say so at start, not at the first pin.
  if (options.verifyCurrentHandle && options.autoAppRegistration?.pinHandle && !options.autoAppRegistration.pinVerifiedHandle)
    throw new Error("relay handle verification needs pinVerifiedHandle");
  const pendingHandlePins = new Map<string, Promise<unknown>>();
  const pendingHandlePinCounts = new Map<string, number>();
  const sockets = new Set<Socket>();
  const reloadPublicPolicySnapshot = (
    input: RelayPublicPolicySnapshot,
  ): void => {
    if (!multiUser || !options.publicDomain || !options.memberRequired)
      throw new Error("relay policy reload unavailable");
    const candidate = validatedRelayPublicPolicySnapshot(
      input,
      options.publicDomain,
    );
    if (
      candidate.publicVisitorWritePolicies.length &&
      !options.publicVisitorWriteLedger
    ) {
      throw new Error("visitor policy ledger unavailable");
    }
    for (const route of customDomainRoutes.values()) {
      if (!candidate.publicDispatchRoutes.has(route.user))
        throw new Error("custom domain route would lose owner");
    }
    // Build the gate before changing any request-visible map. It reuses the same
    // durable ledger, preserving replay and rate history across policy renewal.
    const nextVisitorGate = candidate.publicVisitorWritePolicies.length
      ? createPublicAppVisitorWriteGate(
          candidate.publicVisitorWritePolicies,
          options.publicVisitorWriteLedger!,
        )
      : undefined;
    const nextKeys = new Map(candidate.trustedHostKeys);
    const nextOwners = new Map(candidate.hostOwnerMemberIds);
    // (출처: #106092) ⓑ — reload 후보에 member-service 결속 집합도 반영한다.
    const nextMemberServiceServerIds = candidate.memberServiceServerIds
      ? new Set(candidate.memberServiceServerIds)
      : undefined;
    const replaced = new Set(
      [...trustedHostKeys.keys()].filter(
        (serverId) =>
          nextKeys.get(serverId) !== trustedHostKeys.get(serverId) ||
          nextOwners.get(serverId) !== hostOwnerMemberIds?.get(serverId) ||
          // (출처: #106092) ⓑ — 결속 등재·해제도 권한 변경: 재심사(fail-closed).
          // (출처: #106214) ⓑ 회귀 수리 — 양변 ?? false: 미구성 시 무변경.
          (nextMemberServiceServerIds?.has(serverId) ?? false) !==
            (memberServiceServerIds?.has(serverId) ?? false),
      ),
    );
    trustedHostKeys = nextKeys;
    hostOwnerMemberIds = nextOwners;
    listedOwnerIds = new Set(nextOwners.values());
    memberServiceServerIds = nextMemberServiceServerIds;
    publicRoutes = candidate.publicDispatchRoutes;
    publicReadableApps = new Set(candidate.publicReadableApps);
    publicReadExpiresAt = new Map(candidate.publicReadExpiresAt);
    visitorPolicies = [...candidate.publicVisitorWritePolicies];
    visitorGate = nextVisitorGate;
    if (managedEnrollment) {
      for (const evictedId of managedEnrollment.reconcileWithStaticPolicy({
        trustedHostKeys,
        hostOwnerMemberIds,
        memberServiceServerIds,
        publicRoutes,
        publicUserId: options.publicUserId,
        publicServerId: options.publicServerId,
      })) {
        replaced.add(evictedId);
      }
    }
    for (const socket of sockets)
      if (replaced.has(socket.data.serverId))
        socket.close(1008, "host authority changed");
  };
  const resolveTrustedHostKey = (serverId: string): string | undefined =>
    trustedHostKeys.get(serverId) ?? managedEnrollment?.getHostKey(serverId);
  const resolveHostOwnerMemberId = (serverId: string): string | undefined =>
    hostOwnerMemberIds?.get(serverId) ??
    managedEnrollment?.getHostOwner(serverId);
  const resolvePublicRoute = (user: string): PublicDispatchRoute | undefined =>
    publicRoutes?.get(user) ??
    (user === options.publicUserId && options.publicServerId
      ? {
          serverId: options.publicServerId,
          ownerMemberId: hostOwnerMemberIds?.get(options.publicServerId) ?? "",
        }
      : undefined) ??
    managedEnrollment?.getRouteForUser(user);
  const enrollManagedHost = (
    request: unknown,
  ): ManagedHostEnrollmentOutcome => {
    if (!managedEnrollment) {
      return {
        ok: false,
        code: "invalid-request",
        status: 404,
        reason: "managed host enrollment is not enabled",
      };
    }
    // A lookup can prune an expired enrollment before the heartbeat observes it.
    // Remember whether this is a new lease so stale sockets cannot survive a
    // subsequent enrollment of the same serverId under a different identity.
    const serverId = (
      request as { attestation?: { serverId?: unknown } } | null
    )?.attestation?.serverId;
    const previous =
      typeof serverId === "string"
        ? managedEnrollment.getHost(serverId)
        : undefined;
    const outcome = managedEnrollment.enroll(request, {
      trustedHostKeys,
      hostOwnerMemberIds,
      memberServiceServerIds,
      publicRoutes,
      publicUserId: options.publicUserId,
      publicServerId: options.publicServerId,
    });
    if (outcome.ok && !previous && !trustedHostKeys.has(outcome.serverId)) {
      for (const ws of [...sockets]) {
        if (ws.data.serverId === outcome.serverId) {
          drop(ws);
          ws.close(1008, "host enrollment expired");
        }
      }
    }
    if (outcome.ok) for (const ws of [...sockets]) {
      if (!trustedHostKeys.has(ws.data.serverId) && !managedEnrollment.getHost(ws.data.serverId)) {
        drop(ws); ws.close(1008, "computer enrollment ended");
      }
    }
    return outcome;
  };
  let activeMemberChecks = 0;
  const roomFor = (id: string): Room => {
    let room = rooms.get(id);
    if (!room) {
      room = {
        // (출처: #39104) ⓑ1 — 서비스(ems_) 연결 목록(호스트 슬롯과 분리).
        services: new Set(),
        clients: new Map(),
        publicRequests: new Map(),
        hostFrameCredits: new Map(),
        publicSlots: 0,
        nextId: 1,
        bytes: 0,
        failures: {},
      };
      rooms.set(id, room);
    }
    return room;
  };
  const fail = (room: Room, reason: string) => {
    room.failures[reason] = (room.failures[reason] ?? 0) + 1;
  };
  type MemberCredential = {
    token: string;
    source: "protocol" | "authorization";
  };
  const memberCredentials = (req: Request): MemberCredential[] => {
    const credentials: MemberCredential[] = [];
    const bearer = /^Bearer\s+(emt_[A-Za-z0-9_-]+)$/i.exec(
      req.headers.get("authorization") ?? "",
    )?.[1];
    if (bearer) credentials.push({ token: bearer, source: "authorization" });
    const protocol = req.headers
      .get("sec-websocket-protocol")
      ?.split(",")
      .map((value) => value.trim())
      .find((value) => /^emt_[A-Za-z0-9_-]+$/.test(value));
    if (protocol) credentials.push({ token: protocol, source: "protocol" });
    return credentials;
  };
  type MemberGate =
    | { status: "allowed"; consumed: MemberCredential[] }
    | { status: "denied" | "foreign" | "busy"; consumed: [] };
  const memberAuthorized = async (
    req: Request,
    serverId: string,
  ): Promise<MemberGate> => {
    if (!options.memberRequired) return { status: "allowed", consumed: [] };
    const credentials = memberCredentials(req);
    if (!credentials.length) return { status: "denied", consumed: [] };
    if (activeMemberChecks >= MAX_MEMBER_CHECKS)
      return { status: "busy", consumed: [] };
    activeMemberChecks += 1;
    const consumed: MemberCredential[] = [];
    let foreignMember = false;
    try {
      const ownerId = resolveHostOwnerMemberId(serverId);
      if (!ownerId) return { status: "denied", consumed: [] };
      for (const credential of credentials) {
        let member: { memberId: string; monthLimit?: "free" | "unlimited" } | null = null;
        try {
          member = await options.validateMemberToken!(
            credential.token,
            serverId,
          );
        } catch {
          /* fail closed */
        }
        if (member?.memberId === ownerId) {
          trafficMeter?.setMonthLimit(ownerId, member.monthLimit === "unlimited" ? "unlimited" : "free");
          consumed.push(credential);
        }
        else if (member) foreignMember = true;
      }
    } finally {
      activeMemberChecks -= 1;
    }
    return consumed.length
      ? { status: "allowed", consumed }
      : { status: foreignMember ? "foreign" : "denied", consumed: [] };
  };
  const sendControl = (ws: Socket, value: object) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const encoded = JSON.stringify(value);
    if ((ws.data.pacedSocketSlot && ws.getBufferedAmount() + Buffer.byteLength(encoded) + 32 > MAX_PACED_SOCKET_BUFFER) ||
        (ws.data.pacedHostSlot && ws.getBufferedAmount() + Buffer.byteLength(encoded) + 32 > MAX_PACED_HOST_BUFFER)) {
      ws.close(1013, "relay waiting capacity reached");
      return;
    }
    ws.send(encoded);
    if (ws.data.pacedSocketSlot || ws.data.pacedHostSlot) observeWaitingPeak();
  };
  trafficMeter?.onNotice((memberId, state, endsAt) => {
    const notice = { type: "relay-traffic-state", state, endsAt };
    for (const room of rooms.values()) {
      if (room.host?.data.memberId === memberId) sendControl(room.host, notice);
      for (const client of room.clients.values()) if (client.data.memberId === memberId) sendControl(client, notice);
    }
  });
  type PausableSocket = Socket & { pause?: () => void; resume?: () => void };
  const clearPausedIngress = (ws: Socket) => {
    const state = ws.data.inboundWait;
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    pausedIngressBytes -= state.bytes;
    const memberId = ws.data.memberId;
    if (memberId) {
      const left = (pausedIngressByMember.get(memberId) ?? 0) - state.bytes;
      if (left > 0) pausedIngressByMember.set(memberId, left);
      else pausedIngressByMember.delete(memberId);
    }
    ws.data.inboundWait = undefined;
    if (ws.data.clientId !== undefined) finishSlowWait(memberId, `${ws.data.serverId}:${ws.data.clientId}:in`);
  };
  const refusePausedIngress = (ws: Socket) => {
    sendControl(ws, { type: "traffic-refused", retryAfter: 60, message: ws.data.preferKorean
      ? "지금은 전송량이 많아 잠시 뒤에 이어집니다. 1분 뒤 다시 열어 주세요."
      : "A lot of data is moving right now. Please open this again in a minute." });
    clearPausedIngress(ws);
    ws.close(1013, "relay waiting capacity reached");
  };
  const drainPausedIngress = (ws: Socket) => {
    const data = ws.data;
    const state = data.inboundWait;
    const room = rooms.get(data.serverId);
    if (!state || ws.readyState !== WebSocket.OPEN || !room?.host || data.clientId === undefined) {
      clearPausedIngress(ws); return;
    }
    if (!monthlyPacing && Date.now() - state.startedAt >= 65_000) { refusePausedIngress(ws); return; }
    while (state.frames.length) {
      const frame = state.frames[0]!;
      if (room.host.data.pacedHostSlot && room.host.getBufferedAmount() + frame.bytes.byteLength + 36 > MAX_PACED_HOST_BUFFER - HOST_CONTROL_HEADROOM) {
        state.timer = setTimeout(() => drainPausedIngress(ws), 250);
        return;
      }
      const minute = Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000);
      const result = frame.credit && frame.credit.bytes === frame.bytes.byteLength && frame.credit.minute === minute
        ? "allowed" : meterFor(data.memberId)?.charge(data.memberId, data.connectionId, frame.bytes.byteLength, "ingress", frame.credit?.trafficClass ?? "bulk");
      if (result === "limited") {
        state.timer = setTimeout(() => drainPausedIngress(ws), 250);
        return;
      }
      if (result && result !== "allowed") {
        clearPausedIngress(ws);
        ws.close(1011, "usage ledger unavailable");
        return;
      }
      state.frames.shift();
      state.bytes -= frame.bytes.byteLength;
      pausedIngressBytes -= frame.bytes.byteLength;
      if (data.memberId) {
        const left = (pausedIngressByMember.get(data.memberId) ?? 0) - frame.bytes.byteLength;
        if (left > 0) pausedIngressByMember.set(data.memberId, left);
        else pausedIngressByMember.delete(data.memberId);
      }
      if (monthlyPacing && state.paused && data.memberId &&
          pausedIngressBytes + MAX_FRAME_BYTES <= MAX_PAUSED_INGRESS_BYTES &&
          (pausedIngressByMember.get(data.memberId) ?? 0) + MAX_FRAME_BYTES <= MAX_PAUSED_INGRESS_PER_MEMBER) {
        (ws as PausableSocket).resume?.();
        state.paused = false;
      }
      room.bytes += frame.bytes.byteLength;
      room.host.send(encodeClientId(data.clientId, frame.bytes));
      if (room.host.data.pacedHostSlot) observeWaitingPeak();
    }
    clearPausedIngress(ws);
    (ws as PausableSocket).resume?.();
    sendControl(ws, { type: "traffic-resume" });
  };
  const waitForIngress = (ws: Socket, bytes: Uint8Array, credit?: FrameCredit): boolean => {
    const memberId = ws.data.memberId;
    const socket = ws as PausableSocket;
    if (!memberId || typeof socket.pause !== "function" || typeof socket.resume !== "function") return false;
    const previous = ws.data.inboundWait;
    if (options.trafficCap && "free" in options.trafficCap && !(ownerTrafficMeter && listedOwnerIds.has(memberId))) {
      const limits = options.trafficCap.free;
      const textShare = Math.max(1, Math.floor(limits.memberBytesPerMinute / 20));
      const memberLimit = legacyMinutePacing ? limits.memberBytesPerMinute : credit?.trafficClass === "text" ? textShare : Math.max(1, limits.memberBytesPerMinute - textShare);
      if (bytes.byteLength > memberLimit || bytes.byteLength > limits.connectionBytesPerMinute) return false;
    }
    if (pausedIngressBytes + bytes.byteLength > MAX_PAUSED_INGRESS_BYTES ||
        (pausedIngressByMember.get(memberId) ?? 0) + bytes.byteLength > MAX_PAUSED_INGRESS_PER_MEMBER) return false;
    const state: NonNullable<SocketData["inboundWait"]> = previous ?? { frames: [], bytes: 0, startedAt: Date.now() };
    state.frames.push({ bytes: Uint8Array.from(bytes), credit });
    state.bytes += bytes.byteLength;
    pausedIngressBytes += bytes.byteLength;
    pausedIngressByMember.set(memberId, (pausedIngressByMember.get(memberId) ?? 0) + bytes.byteLength);
    observeWaitingPeak();
    ws.data.inboundWait = state;
    if (!previous) {
      recordSlowWait(memberId, `${ws.data.serverId}:${ws.data.clientId}:in`);
      sendControl(ws, { type: "traffic-wait" });
      state.timer = setTimeout(() => drainPausedIngress(ws), 250);
    }
    // Keep control frames readable while there is room for another full data frame.
    if (!state.paused && (!monthlyPacing || pausedIngressBytes + MAX_FRAME_BYTES > MAX_PAUSED_INGRESS_BYTES ||
        (pausedIngressByMember.get(memberId) ?? 0) + MAX_FRAME_BYTES > MAX_PAUSED_INGRESS_PER_MEMBER)) {
      socket.pause();
      state.paused = true;
    }
    return true;
  };
  const clearLegacyOutbound = (client: Socket) => {
    const state = client.data.outboundWait;
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    legacyOutboundBytes -= state.bytes;
    const memberId = client.data.memberId;
    if (memberId) {
      const left = (legacyOutboundByMember.get(memberId) ?? 0) - state.bytes;
      if (left > 0) legacyOutboundByMember.set(memberId, left); else legacyOutboundByMember.delete(memberId);
    }
    client.data.outboundWait = undefined;
    if (client.data.clientId !== undefined) finishSlowWait(memberId, `${client.data.serverId}:${client.data.clientId}:out`);
  };
  const drainLegacyOutbound = (client: Socket) => {
    const state = client.data.outboundWait;
    const data = client.data;
    const room = rooms.get(data.serverId);
    if (!state || client.readyState !== WebSocket.OPEN || !room || room.host !== state.host || data.clientId === undefined) {
      clearLegacyOutbound(client); return;
    }
    if (!monthlyPacing && Date.now() - state.startedAt >= 65_000) { clearLegacyOutbound(client); refusePausedIngress(client); return; }
    while (state.frames.length) {
      const frame = state.frames[0]!;
      if (client.getBufferedAmount() + frame.bytes.byteLength + 32 > MAX_PACED_SOCKET_BUFFER) {
        state.timer = setTimeout(() => drainLegacyOutbound(client), 250); return;
      }
      const minute = Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000);
      const result = frame.credit && frame.credit.bytes === frame.bytes.byteLength && frame.credit.minute === minute
        ? "allowed" : meterFor(data.memberId)?.charge(data.memberId, data.connectionId, frame.bytes.byteLength, "egress", frame.credit?.trafficClass ?? "bulk");
      if (result === "limited") { state.timer = setTimeout(() => drainLegacyOutbound(client), 250); return; }
      if (result && result !== "allowed") { clearLegacyOutbound(client); client.close(1011, "usage ledger unavailable"); return; }
      state.frames.shift();
      state.bytes -= frame.bytes.byteLength;
      legacyOutboundBytes -= frame.bytes.byteLength;
      if (data.memberId) {
        const left = (legacyOutboundByMember.get(data.memberId) ?? 0) - frame.bytes.byteLength;
        if (left > 0) legacyOutboundByMember.set(data.memberId, left); else legacyOutboundByMember.delete(data.memberId);
      }
      room.bytes += frame.bytes.byteLength;
      client.send(frame.bytes);
      observeWaitingPeak();
    }
    clearLegacyOutbound(client);
    if (room.host) sendControl(room.host, { type: "client-traffic-resume", clientId: data.clientId });
  };
  const waitForLegacyOutbound = (client: Socket, host: Socket, bytes: Uint8Array, credit?: FrameCredit): boolean => {
    const memberId = client.data.memberId;
    if (!memberId || bytes.byteLength + 32 > MAX_PACED_SOCKET_BUFFER ||
        legacyOutboundBytes + bytes.byteLength > MAX_LEGACY_OUTBOUND_BYTES ||
        (legacyOutboundByMember.get(memberId) ?? 0) + bytes.byteLength > MAX_LEGACY_OUTBOUND_PER_MEMBER) return false;
    if (options.trafficCap && "free" in options.trafficCap && !(ownerTrafficMeter && listedOwnerIds.has(memberId))) {
      const limits = options.trafficCap.free;
      const textShare = Math.max(1, Math.floor(limits.memberBytesPerMinute / 20));
      const memberLimit = legacyMinutePacing ? limits.memberBytesPerMinute : credit?.trafficClass === "text" ? textShare : Math.max(1, limits.memberBytesPerMinute - textShare);
      if (bytes.byteLength > memberLimit || bytes.byteLength > limits.connectionBytesPerMinute) return false;
    }
    const previous = client.data.outboundWait;
    const state: NonNullable<SocketData["outboundWait"]> = previous ?? { host, frames: [], bytes: 0, startedAt: Date.now() };
    if (state.host !== host) return false;
    state.frames.push({ bytes: Uint8Array.from(bytes), credit });
    state.bytes += bytes.byteLength;
    legacyOutboundBytes += bytes.byteLength;
    legacyOutboundByMember.set(memberId, (legacyOutboundByMember.get(memberId) ?? 0) + bytes.byteLength);
    peakLegacyOutboundBytes = Math.max(peakLegacyOutboundBytes, legacyOutboundBytes);
    peakLegacyOutboundPerMember = Math.max(peakLegacyOutboundPerMember, legacyOutboundByMember.get(memberId) ?? 0);
    client.data.outboundWait = state;
    observeWaitingPeak();
    if (!previous) {
      recordSlowWait(memberId, `${client.data.serverId}:${client.data.clientId}:out`);
      sendControl(host, { type: "client-traffic-wait", clientId: client.data.clientId });
      state.timer = setTimeout(() => drainLegacyOutbound(client), 250);
    }
    return true;
  };
  const deliverPublicFrame = (room: Room, ws: Socket, clientId: number, pending: PublicRequest, frame: Uint8Array) => {
    const opened = pending.channel.open(frame);
    if (!opened.ok) {
      try { pending.streamController?.error(new Error("invalid relay ciphertext")); } catch { /* already closed */ }
      clearTimeout(pending.timer);
      room.publicRequests.delete(clientId);
      pending.releaseSlot();
      pending.resolve(new Response("Bad gateway", { status: 502 }));
      return;
    }
    const decoded = pending.decoder.decode(opened.value);
    if (!decoded.ok) {
      try { pending.streamController?.error(new Error("invalid relay frame")); } catch { /* already closed */ }
      clearTimeout(pending.timer);
      room.publicRequests.delete(clientId);
      pending.releaseSlot();
      pending.resolve(new Response("Bad gateway", { status: 502 }));
      return;
    }
    if (decoded.value.kind === "data") {
      if (pending.pacedPublic && pending.response?.stream && decoded.value.data[0] === 0 && pending.streamController) {
        // Raw chunk form is only requested by paced public HTTP requests.
        pending.streamController.enqueue(decoded.value.data.subarray(1));
        observeWaitingPeak();
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(new TextDecoder().decode(decoded.value.data));
      } catch {
        try { pending.streamController?.error(new Error("invalid relay response")); } catch { /* already closed */ }
        clearTimeout(pending.timer);
        room.publicRequests.delete(clientId);
        pending.releaseSlot();
        pending.resolve(new Response("Bad gateway", { status: 502 }));
        return;
      }
      if (
        parsed &&
        typeof parsed === "object" &&
        "chunk" in parsed &&
        typeof (parsed as { chunk?: unknown }).chunk === "string"
      ) {
        // 출처: #39009 — 스트리밍 chunk 프레임: scaffold 바디에 도착
        // 순서대로 base64 디코드해 이어 붙인다.
        if (pending.streamController) {
          pending.streamController.enqueue(
            new Uint8Array(
              Buffer.from((parsed as { chunk: string }).chunk, "base64"),
            ),
          );
          if (pending.pacedPublic) observeWaitingPeak();
        }
        return;
      }
      pending.response = parsed as PublicResponse;
      if (pending.response && pending.response.stream) {
        // 출처: #39009 — 헤더-only `stream:true` envelope: scaffold
        // Response 로 지금 바로 조기 resolve 하되, pending 은 뒤따르는
        // `{chunk}`/close 프레임을 받기 위해 등록 상태로 남긴다.
        const scaffold = responseFromPublicEnvelope(
          pending.response,
          pending.publicHost,
          pending.internalHost,
          pending,
        );
        if (pending.streamController) {
          clearTimeout(pending.timer);
          pending.resolve(scaffold);
          return;
        }
        // 출처: #39009 — scaffold 를 못 만든 잘못된 envelope — 기존 502 정리.
        clearTimeout(pending.timer);
        room.publicRequests.delete(clientId);
        pending.releaseSlot();
        pending.resolve(scaffold);
        return;
      }
    } else if (decoded.value.kind === "close") {
      clearTimeout(pending.timer);
      room.publicRequests.delete(clientId);
      pending.releaseSlot();
      if (pending.streamController) {
        // 출처: #39009 — 스트리밍 응답 종료: scaffold 바디에 EOF 를
        // 보내 소비자 fetch 가 정상 끝맺음을 읽게 한다.
        try {
          pending.streamController.close();
        } catch {
          // 이미 닫혔으면 무시한다.
        }
      }
      pending.resolve(
        responseFromPublicEnvelope(
          pending.response,
          pending.publicHost,
          pending.internalHost,
        ),
      );
      sendControl(ws, { type: "client-disconnected", clientId });
    }
  };
  const clearPublicLegacy = (pending: PublicRequest) => {
    const state = pending.outboundWait;
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    legacyOutboundBytes -= state.bytes;
    if (pending.memberId) {
      const left = (legacyOutboundByMember.get(pending.memberId) ?? 0) - state.bytes;
      if (left > 0) legacyOutboundByMember.set(pending.memberId, left); else legacyOutboundByMember.delete(pending.memberId);
    }
    state.frames.length = 0;
    pending.outboundWait = undefined;
    finishSlowWait(pending.memberId, `${state.serverId}:${state.clientId}:out`);
  };
  const refusePublicLegacy = (room: Room, host: Socket, id: number, pending: PublicRequest, ledgerUnavailable = false) => {
    clearTimeout(pending.timer);
    room.publicRequests.delete(id);
    clearPublicLegacy(pending);
    try { pending.streamController?.error(new Error("relay waiting capacity reached")); } catch { /* already closed */ }
    pending.releaseSlot();
    if (!ledgerUnavailable) options.overCapTransportGuard?.recordOverCap429(
      `app:${pending.publicHost}`, options.trafficNowForTesting?.() ?? Date.now(),
    );
    pending.resolve(ledgerUnavailable ? new Response("Bad gateway", { status: 503 }) : pending.trafficRefusal());
    sendControl(host, { type: "client-disconnected", clientId: id });
  };
  const drainPublicLegacy = (room: Room, id: number, pending: PublicRequest) => {
    const state = pending.outboundWait;
    if (!state || room.publicRequests.get(id) !== pending || room.host !== state.host) { clearPublicLegacy(pending); return; }
    if (!monthlyPacing && Date.now() - state.startedAt >= 65_000) { refusePublicLegacy(room, state.host, id, pending); return; }
    if (monthlyPacing) pending.touchTimeout?.();
    while (state.frames.length) {
      const frame = state.frames[0]!;
      if (pending.streamController && (pending.streamController.desiredSize ?? 0) <= 0) {
        state.timer = setTimeout(() => drainPublicLegacy(room, id, pending), 250); return;
      }
      const minute = Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000);
      const result = frame.credit && frame.credit.bytes === frame.bytes.byteLength && frame.credit.minute === minute
        ? "allowed" : meterFor(pending.memberId)?.charge(pending.memberId, pending.connectionId, frame.bytes.byteLength, "egress", frame.credit?.trafficClass ?? "bulk");
      if (result === "limited") { state.timer = setTimeout(() => drainPublicLegacy(room, id, pending), 250); return; }
      if (result && result !== "allowed") { refusePublicLegacy(room, state.host, id, pending, true); return; }
      state.frames.shift();
      state.bytes -= frame.bytes.byteLength;
      legacyOutboundBytes -= frame.bytes.byteLength;
      if (pending.memberId) {
        const left = (legacyOutboundByMember.get(pending.memberId) ?? 0) - frame.bytes.byteLength;
        if (left > 0) legacyOutboundByMember.set(pending.memberId, left); else legacyOutboundByMember.delete(pending.memberId);
      }
      room.bytes += frame.bytes.byteLength;
      deliverPublicFrame(room, state.host, id, pending, frame.bytes);
      if (pending.outboundWait !== state) return;
    }
    clearPublicLegacy(pending);
    if (room.host) sendControl(room.host, { type: "client-traffic-resume", clientId: id });
  };
  const waitForPublicLegacy = (room: Room, host: Socket, id: number, pending: PublicRequest, bytes: Uint8Array, credit?: FrameCredit): boolean => {
    const memberId = pending.memberId;
    if (!memberId || (pending.streamController && bytes.byteLength > MAX_PACED_PUBLIC_FRAME_BYTES) ||
        legacyOutboundBytes + bytes.byteLength > MAX_LEGACY_OUTBOUND_BYTES ||
        (legacyOutboundByMember.get(memberId) ?? 0) + bytes.byteLength > MAX_LEGACY_OUTBOUND_PER_MEMBER) return false;
    if (options.trafficCap && "free" in options.trafficCap && !(ownerTrafficMeter && listedOwnerIds.has(memberId))) {
      const limits = options.trafficCap.free;
      const textShare = Math.max(1, Math.floor(limits.memberBytesPerMinute / 20));
      const memberLimit = legacyMinutePacing ? limits.memberBytesPerMinute : credit?.trafficClass === "text" ? textShare : Math.max(1, limits.memberBytesPerMinute - textShare);
      if (bytes.byteLength > memberLimit || bytes.byteLength > limits.connectionBytesPerMinute) return false;
    }
    const previous = pending.outboundWait;
    const state: NonNullable<PublicRequest["outboundWait"]> = previous ?? { host, serverId: host.data.serverId, clientId: id, frames: [], bytes: 0, startedAt: Date.now() };
    if (state.host !== host) return false;
    state.frames.push({ bytes: Uint8Array.from(bytes), credit });
    state.bytes += bytes.byteLength;
    legacyOutboundBytes += bytes.byteLength;
    legacyOutboundByMember.set(memberId, (legacyOutboundByMember.get(memberId) ?? 0) + bytes.byteLength);
    peakLegacyOutboundBytes = Math.max(peakLegacyOutboundBytes, legacyOutboundBytes);
    peakLegacyOutboundPerMember = Math.max(peakLegacyOutboundPerMember, legacyOutboundByMember.get(memberId) ?? 0);
    pending.outboundWait = state;
    observeWaitingPeak();
    if (!previous) {
      recordSlowWait(memberId, `${host.data.serverId}:${id}:out`);
      sendControl(host, { type: "client-traffic-wait", clientId: id });
      state.timer = setTimeout(() => drainPublicLegacy(room, id, pending), 250);
    }
    return true;
  };
  const drop = (ws: Socket) => {
    const data = ws.data;
    clearPausedIngress(ws);
    clearLegacyOutbound(ws);
    if (data.pacedHostSlot) {
      data.pacedHostSlot = false;
      pacedHosts -= 1;
      if (data.memberId) {
        const left = (pacedHostsByMember.get(data.memberId) ?? 1) - 1;
        if (left > 0) pacedHostsByMember.set(data.memberId, left);
        else pacedHostsByMember.delete(data.memberId);
      }
    }
    if (data.pacedSocketSlot) {
      data.pacedSocketSlot = false;
      pacedSockets -= 1;
      if (data.memberId) {
        const left = (pacedSocketsByMember.get(data.memberId) ?? 1) - 1;
        if (left > 0) pacedSocketsByMember.set(data.memberId, left);
        else pacedSocketsByMember.delete(data.memberId);
      }
    }
    forgetTrafficConnection(data.connectionId);
    if (data.authTimer) clearTimeout(data.authTimer);
    if (data.outside) {
      if (data.outside.timer) clearTimeout(data.outside.timer);
      if (data.outside.waits) { data.outside.waits = false; outsideCounter.done(data.outside.visitor); }
    }
    sockets.delete(ws);
    const room = rooms.get(data.serverId);
    if (!room) return;
    if (!data.authenticated) {
      if (
        !room.host &&
        room.clients.size === 0 &&
        !Array.from(sockets).some(
          (peer) => peer.data.serverId === data.serverId,
        )
      )
        rooms.delete(data.serverId);
      return;
    }
    // (출처: #39104) ⓑ1 수리 — 서비스 자격(ems_) 연결 정리: 호스트 슬롯·
    // 공개 요청에는 영향 없이 services 목록에서만 뺀다.
    if (data.role === "host" && data.memberService === true) {
      room.services.delete(ws);
    }
    if (data.role === "host" && room.host === ws) {
      room.host = undefined;
      room.hostPublicKey = undefined;
      room.deviceTickets = undefined;
      room.outsideDoor = undefined;
      room.hostFrameCredits.clear();
      for (const request of room.publicRequests.values()) {
        clearTimeout(request.timer);
        try { request.streamController?.error(new Error("relay host disconnected")); } catch { /* already closed */ }
        request.releaseSlot();
        request.resolve(new Response("Host unavailable", { status: 502 }));
      }
      room.publicRequests.clear();
      const clients = [...room.clients.values()];
      for (const client of clients) if (client.data.clientId !== undefined) {
        clearLegacyOutbound(client);
        finishSlowWait(client.data.memberId, `${data.serverId}:${client.data.clientId}:out`);
        finishSlowWait(client.data.memberId, `${data.serverId}:${client.data.clientId}:in`);
      }
      room.clients.clear();
      for (const client of clients) client.close(1012, "host disconnected");
    } else if (
      data.role === "client" &&
      data.clientId !== undefined &&
      room.clients.get(data.clientId) === ws
    ) {
      room.clients.delete(data.clientId);
      finishSlowWait(data.memberId, `${data.serverId}:${data.clientId}:out`);
      finishSlowWait(data.memberId, `${data.serverId}:${data.clientId}:in`);
      room.hostFrameCredits.delete(data.clientId);
      if (room.host)
        sendControl(room.host, {
          type: "client-disconnected",
          clientId: data.clientId,
        });
    }
    if (
      !room.host &&
      room.clients.size === 0 &&
      !Array.from(sockets).some((peer) => peer.data.serverId === data.serverId)
    )
      rooms.delete(data.serverId);
  };
  const capacity = (ws: Socket, length: number): boolean => {
    const data = ws.data;
    const now = Date.now(), times = options.wholeHost && data.role === "host" ? relayCapacity.wholeHostTimes : 1;
    data.tokens = Math.min(
      BURST_BYTES * times,
      data.tokens + ((now - data.refillAt) * BYTES_PER_SECOND * times) / 1000,
    );
    data.refillAt = now;
    if (length > data.tokens) return false;
    data.tokens -= length;
    return true;
  };
  // Relay channel carries only a daily, app-scoped pseudonym, never the address.
  let visitorDay = -1;
  let visitorSalt = randomBytes(32);
  const publicFetch = async (req: Request, socket?: string, arrived = false): Promise<Response> => {
    const hostHeader = req.headers.get("host") ?? "";
    const normalizedHost = hostHeader
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, "")
      .replace(/\.$/, "");
    const outsideName = options.outsideLines && req.method === "GET" && new URL(req.url).pathname === "/terminal" ? outsideHandle(normalizedHost, options.publicDomain) : undefined;
    if (outsideName) return outsidePageFor(outsideName);
    // Before any handle: whoever holds this name by mistake serves nothing at it.
    if (options.outsideLines && options.publicDomain && normalizedHost === `${COMMON_NAME}.${options.publicDomain}`) return req.method === "GET" ? outsidePageFor(COMMON_NAME) : publicNotFound();
    const whole = options.wholeHost !== undefined;
    if (whole && normalizedHost !== `${options.publicUserId}.${options.publicDomain}`) return publicNotFound();
    // A browser gets a fixed relay-owned page whenever its bare host is not connected.
    // Check the live room immediately before deciding; do not consult member services.
    const visitorSuffix = `.elanous.app`;
    const visitorHandle = options.publicDomain === "elanous.app" && normalizedHost.endsWith(visitorSuffix)
      ? normalizedHost.slice(0, -visitorSuffix.length) : "";
    if (!whole && req.method === "GET" && /(?:^|,)\s*text\/html(?:\s*;|\s*,|\s*$)/i.test(req.headers.get("accept") ?? "")
      && /^[a-z][a-z0-9]{2,19}$/.test(visitorHandle)
      && !["www", "docs", "api", "admin", "relay", "mail"].includes(visitorHandle)) {
      const route = resolvePublicRoute(visitorHandle);
      const live = route && rooms.get(route.serverId);
      // Under /app/ is the owner's own door: the one-time hand-over arrives without a cookie, and an ended session needs the sign-in page.
      const ownerDoor = /^\/app(?:\/|$)/.test(new URL(req.url).pathname);
      if (!live?.host || !live.hostPublicKey || (!ownerDoor && !memberCredentials(req).length && !WEBCHAT_SESSION_COOKIE.test(req.headers.get("cookie") ?? "")))
        return handleVisitorPage(visitorHandle, req.headers.get("accept-language"), new URL(req.url).search === ARRIVAL_OUTDATED, req.headers.get("user-agent"));
    }
    if (!arrived && arrivalInAddress(req)) return arrivalRefused();
    // The sign-in page brings a member home with a ticket in a form. Only at a bare handle; an app's own address keeps its POST.
    const arrivalHandle = !whole && req.method === "POST" && new URL(req.url).pathname === ARRIVAL_PATH && options.publicDomain
      && normalizedHost.endsWith(`.${options.publicDomain}`) ? normalizedHost.slice(0, -options.publicDomain.length - 1) : "";
    if (/^[a-z][a-z0-9]{2,19}$/.test(arrivalHandle)) {
      if (activeVisitorChecks >= MAX_MEMBER_CHECKS) return arrivalRefused();
      activeVisitorChecks += 1;
      const ticket = await arrivalTicket(req).finally(() => { activeVisitorChecks -= 1; });
      return ticket ? arrivalAnswer(await publicFetch(arrivalForComputer(req, ticket), socket, true), ticket, arrivalHandle) : arrivalRefused();
    }
    const customRoute = customDomainRoutes.get(normalizedHost);
    let publicApp = whole ? { app: "", user: options.publicUserId! } :
      parsePublicAppHost(hostHeader, options.publicDomain) ??
      (customRoute
        ? { app: customRoute.app, user: customRoute.user }
        : undefined);
    // An app that runs on a member's computer and was opened by hand keeps its address; every other app address is a published page.
    if (options.publishedSites && publicApp && !customRoute && !publicReadableApps.has(`${publicApp.user}/${publicApp.app}`)
      && !managedEnrollment?.listPublicReadableAppsForUser(publicApp.user).includes(publicApp.app)
      && !memberCredentials(req).length && !WEBCHAT_SESSION_COOKIE.test(req.headers.get("cookie") ?? ""))
      return options.publishedSites(req, publicApp, visitorAddress(req, socket));
    // HANDLE-BARE-HOST-WEBCCHAT-PROXY: marks a bare-handle hit so forwarding keeps
    // the member's own public host instead of a synthesized app origin.
    let bareHit = whole;
    // 출처: #39024 — bare 고정 핸들 웹채팅 경로(진입 3종 + 회원 채팅 API 2종)는
    // publicReadableApps "정확히 1개" 게이트보다 앞에서 판정한다. 공개 앱이
    // 0개여도 bare 요청은 회원 Nexus 로 흘러야 하기 때문이다.
    const bareEntryPath = new URL(req.url).pathname;
    // WEBCHAT-SESSION-HISTORY-PERSIST — 회원 대화 목록·내용 읽기(GET 2경로)도 회원 Nexus 로.
    // 회원 Nexus 가 wcs_ 파생 세션을 대조하고 그 회원 소유 세션만 답한다.
    const bareSessionStoreRead =
      req.method === "GET" &&
      (bareEntryPath === "/v1/sessions/store" ||
        /^\/v1\/sessions\/store\/[^/]+$/.test(bareEntryPath));
    const bareSessionStoreWrite =
      (req.method === "PATCH" || req.method === "DELETE") &&
      /^\/v1\/sessions\/store\/[^/]+$/.test(bareEntryPath);
    const bareWebChatNexusPath =
      bareSessionStoreRead ||
      bareSessionStoreWrite ||
      bareEntryPath === "/" ||
      bareEntryPath === "/app/chat" ||
      bareEntryPath.startsWith("/app/chat/") ||
      isBareForwardedApiPath(bareEntryPath) ||
      // MK #109530: PWA 정적 산출물(GET/HEAD /app/_next/static/** 등)도 회원 Nexus 로.
      isBareStaticAssetRequest(req.method, bareEntryPath);
    if (!publicApp) {
      // A bare member host can point only to one explicitly public app on a pinned host.
      // A second app makes the destination ambiguous, so the route stays closed.
      // HANDLE-BARE-HOST-WEBCCHAT-PROXY (OP #99957): the bare handle host now proxies
      // that single public app (the member webchat) instead of 308-redirecting, so the
      // member's own address serves the chat directly and write routes flow through
      // the same per-method gates as the app host.
      const suffix = `.${options.publicDomain}`;
      const bareUser =
        options.publicDomain && normalizedHost.endsWith(suffix)
          ? normalizedHost.slice(0, -suffix.length)
          : "";
      if (
        bareUser &&
        /^[a-z][a-z0-9]{2,19}$/.test(bareUser) &&
        !["www", "docs", "api", "admin", "relay", "mail"].includes(bareUser) &&
        resolvePublicRoute(bareUser) !== undefined
      ) {
        const apps = [
          ...new Set([
            ...[...publicReadableApps].filter((binding) =>
              binding.startsWith(bareUser + "/"),
            ),
            ...(managedEnrollment?.listPublicReadableAppsForUser(bareUser) ??
              []),
          ]),
        ];
        if (apps.length === 1) {
          const app = apps[0]!.slice(bareUser.length + 1);
          const targetHost = `${app}--${bareUser}.${options.publicDomain}`;
          if (
            parsePublicAppHost(targetHost, options.publicDomain)?.app === app
          ) {
            publicApp = { app, user: bareUser };
            bareHit = true;
          }
        } else if (apps.length === 0 && bareWebChatNexusPath) {
          // 출처: #39024 — 공개 앱이 0개여도 bare 웹채팅 경로는 회원 Nexus 로
          // 흐른다. 앱 프록시가 아니므로 "정확히 1개" 게이트에 갇히지 않으며,
          // 앱 이름은 bareNexusRoute 전달에 쓰지 않는다. 복수 공개 앱(모호)은
          // 이전과 같이 닫아 둔다.
          publicApp = { app: "", user: bareUser };
          bareHit = true;
        }
      }
      if (!publicApp) {
        const legacyRoom = options.publicServerId
          ? rooms.get(options.publicServerId)
          : undefined;
        if (legacyRoom) fail(legacyRoom, "public-invalid-host");
        return publicNotFound();
      }
    }
    const serverId = resolvePublicRoute(publicApp.user)?.serverId;
    if (!serverId) {
      const legacyRoom = options.publicServerId
        ? rooms.get(options.publicServerId)
        : undefined;
      if (legacyRoom) fail(legacyRoom, "public-user-mismatch");
      return publicNotFound();
    }
    const room = rooms.get(serverId);
    if (!whole && new URL(req.url).pathname === "/.well-known/elanous/apps") {
      if (req.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      // Source: 내부 문서 `nexus-backend-in-a-box` APP-PUBLIC-LISTING; owner opt-in defaults off.
      const apps = [...publicListedApps]
        .filter((app) => !options.appKillSwitch?.isDown(publicApp.user, app))
        .sort()
        .map(
          (app) => `https://${app}--${publicApp.user}.${options.publicDomain}`,
        );
      return new Response(JSON.stringify({ apps }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
        },
      });
    }
    const reportPath = !whole &&
      new URL(req.url).pathname === "/.well-known/elanous/report";
    if (reportPath) {
      const origin = req.headers.get("origin");
      if (origin !== "https://elanous.app" && origin !== "https://elanous.ai")
        return new Response("Forbidden", { status: 403 });
      const reportHeaders = {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": "content-type",
        vary: "Origin",
        "cache-control": "no-store",
      };
      if (req.method === "OPTIONS")
        return new Response(null, { status: 204, headers: reportHeaders });
      if (req.method !== "POST")
        return new Response("Method not allowed", {
          status: 405,
          headers: reportHeaders,
        });
      if (!options.appKillSwitch)
        return new Response("Unavailable", {
          status: 503,
          headers: reportHeaders,
        });
      // Source: 내부 문서 `nexus-backend-in-a-box` APP-ABUSE-REPORT; bounded category-only ingress.
      const maxReportBytes = 1_024;
      if (
        Number(req.headers.get("content-length") ?? 0) > maxReportBytes ||
        !req.body
      ) {
        return new Response("Invalid report", {
          status: 400,
          headers: reportHeaders,
        });
      }
      let raw = "";
      let bytes = 0;
      const decoder = new TextDecoder();
      const reader = req.body.getReader();
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > maxReportBytes) {
            await reader.cancel();
            return new Response("Invalid report", {
              status: 400,
              headers: reportHeaders,
            });
          }
          raw += decoder.decode(part.value, { stream: true });
        }
        raw += decoder.decode();
      } catch {
        return new Response("Invalid report", {
          status: 400,
          headers: reportHeaders,
        });
      } finally {
        reader.releaseLock();
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return new Response("Invalid report", {
          status: 400,
          headers: reportHeaders,
        });
      }
      if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        Object.keys(payload).join() !== "category" ||
        !["abuse", "phishing", "spam"].includes(
          (payload as { category?: unknown }).category as string,
        )
      ) {
        return new Response("Invalid report", {
          status: 400,
          headers: reportHeaders,
        });
      }
      try {
        options.appKillSwitch.applyIncident({
          userId: publicApp.user,
          appId: publicApp.app,
          incident: "abuse-report",
          reason: (payload as { category: string }).category,
          requestedBy: "public-report",
        });
        for (const [id, pending] of room?.publicRequests ?? []) {
          const target = parsePublicAppHost(
            pending.publicHost,
            options.publicDomain,
          );
          if (target?.app !== publicApp.app || target.user !== publicApp.user)
            continue;
          clearTimeout(pending.timer);
          room?.publicRequests.delete(id);
          pending.releaseSlot();
          pending.resolve(new Response("App unavailable", { status: 403 }));
          if (room?.host)
            sendControl(room.host, {
              type: "client-disconnected",
              clientId: id,
            });
        }
      } catch {
        return new Response("Unavailable", {
          status: 503,
          headers: reportHeaders,
        });
      }
      return new Response(JSON.stringify({ received: true }), {
        status: 202,
        headers: { ...reportHeaders, "content-type": "application/json" },
      });
    }
    const readKey = publicApp.user + "/" + publicApp.app;
    const staticReadable = publicReadableApps.has(readKey);
    const enrolledReadExpiry = managedEnrollment?.getPublicReadExpiry(
      publicApp.user,
      publicApp.app,
    );
    const readExpiry = staticReadable
      ? publicReadExpiresAt.get(readKey)
      : enrolledReadExpiry;
    const nowMs = managedEnrollment ? managedEnrollment.now() : Date.now();
    const effectiveReadableApps =
      !staticReadable && enrolledReadExpiry !== undefined
        ? new Set([...publicReadableApps, readKey])
        : publicReadableApps;
    // WEBCHAT-SESSION-HANDOFF (JUD must ⓑ): after the handoff the bare-origin PWA carries
    // no emt_, only the derived wcs_ web-chat session cookie (HttpOnly, set by the member
    // Nexus on the exchange). The relay cannot read that ledger, so on the two chat routes
    // of a bare handle host only — which go to the member Nexus itself, never to an app —
    // it forwards such a request with its cookie, and the member Nexus decides (handle ·
    // expiry · revocation · pin owner; anything else is its 401).
    // 출처: OP #108575 — handoff 303 착지 직후 같은 wcs_ 세션으로 GET /app/chat ·
    // GET /app/chat/ 문서 2경로도 회원 Nexus 로 포워드한다(착지→문서 200→채팅 한 쌍
    // 끝단 수리). 조건은 채팅 2경로와 동일 — bare 호스트 · wcs_ 쿠키 실림 · 회원
    // 자격증명 없음. 쿠키 없는 문서 GET 은 이 집합 밖이라 memberGate 401 →
    // WEBCHAT-401-LOGIN-PAGE 안내 HTML 로 그대로 떨어진다(다른 경로 확장 0).
    const bareWebChatSession =
      bareHit &&
      ((req.method === "POST" && bareEntryPath === "/v1/prompt/stream") ||
        (req.method === "GET" && bareEntryPath === "/v1/chat/events") ||
        bareSessionStoreRead ||
        bareSessionStoreWrite ||
        (req.method === "GET" &&
          (bareEntryPath === "/app/chat" || bareEntryPath === "/app/chat/" || bareEntryPath === "/app/chat/relay-status" || bareEntryPath === "/app/chat/outside-terminal"))) &&
      !memberCredentials(req).length &&
      WEBCHAT_SESSION_COOKIE.test(req.headers.get("cookie") ?? "");
    // MK #109530: wcs_ 쿠키는 Path=/app/chat 라 /app/_next/* 에 실리지 않는다 →
    // 해시 정적 산출물(비밀 없음)만 무쿠키 통과. 핀/클레임된 bare 핸들(bareHit)에 한정.
    const bareStaticAsset =
      bareHit && isBareStaticAssetRequest(req.method, bareEntryPath);
    const anonymousPublicRead =
      !bareWebChatSession &&
      !bareStaticAsset &&
      (readExpiry === undefined || nowMs < readExpiry) &&
      isAnonymousPublicAppRead(
        req,
        publicApp.user,
        publicApp.app,
        effectiveReadableApps,
      );
    const visitorPolicy =
      visitorGate &&
      !bareWebChatSession &&
      !bareStaticAsset &&
      !memberCredentials(req).length
        ? visitorPolicies.find(
            (policy) =>
              policy.user === publicApp.user &&
              policy.app === publicApp.app &&
              policy.method === req.method &&
              policy.paths.includes(new URL(req.url).pathname),
          )
        : undefined;
    let visitorBody: Uint8Array | undefined;
    if (visitorPolicy) {
      if (options.appKillSwitch?.isDown(publicApp.user, publicApp.app))
        return new Response("App unavailable", { status: 403 });
      if (!room?.host || !room.hostPublicKey)
        return new Response("Host unavailable", { status: 503 });
      // Reuse the established relay admission ceiling; slow bodies cannot create
      // unbounded concurrent reads before the mux/public-slot gate.
      if (activeVisitorChecks >= MAX_MEMBER_CHECKS)
        return new Response("busy", { status: 429 });
      activeVisitorChecks += 1;
      try {
        const decision = await visitorGate!(
          req,
          publicApp.user,
          publicApp.app,
          serverId,
          `https://${publicApp.app}--${publicApp.user}.${options.publicDomain}`,
        );
        if (decision.status === "refused") return decision.response;
        if (decision.status !== "allowed")
          return new Response("unauthorized", { status: 401 });
        visitorBody = decision.body;
      } finally {
        activeVisitorChecks -= 1;
      }
    }
    const anonymousVisitorWrite = visitorBody !== undefined;
    const memberGate =
      whole ||
      anonymousPublicRead ||
      anonymousVisitorWrite ||
      bareWebChatSession ||
      bareStaticAsset ||
      // 출처: OP #108336 — 무쿠키 GET /app/chat/handoff?handoff-token=… 교환 1경로만 통과(판정·실패 401 JSON 사유는 핀 호스트 Nexus consume).
      (bareHit &&
        req.method === "GET" &&
        bareEntryPath === "/app/chat/handoff" &&
        new URL(req.url).searchParams.has("handoff-token") &&
        !memberCredentials(req).length)
        ? { status: "allowed" as const, consumed: [] }
        : await memberAuthorized(req, serverId);
    if (memberGate.status !== "allowed") {
      debug.log("relay.auth", "member-denied", { serverId, route: "public" });
      // A verified member of another host must not learn whether this app is mounted.
      // Match the app-host's missing-app response, including body and content type.
      if (memberGate.status === "foreign") return publicNotFound();
      // WEBCHAT-401-LOGIN-PAGE: bare 핸들 호스트의 세션 없는 «문서 요청»만 401 상태
      // 유지 + 로그인 안내 HTML 본문. API(JSON·SSE)·app 오리진은 기존 본문 그대로.
      // busy(429) 회원은 로그인 안내 대신 기존 busy 본문을 유지한다(JUD must ⓑ).
      if (
        bareHit &&
        memberGate.status !== "busy" &&
        isBareWebchatDocumentRequest(req)
      )
        return new Response(BARE_WEBCHAT_LOGIN_GUIDE_HTML, {
          status: 401,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      return new Response(
        memberGate.status === "busy" ? "busy" : "unauthorized",
        { status: memberGate.status === "busy" ? 429 : 401 },
      );
    }
    if (options.appKillSwitch?.isDown(publicApp.user, publicApp.app))
      return new Response("App unavailable", { status: 403 });
    const publicHost = hostHeader
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, "")
      .replace(/\.$/, "");
    // HANDLE-BARE-HOST-WEBCCHAT-PROXY: a bare handle host has no app origin of
    // its own. Only the webchat PWA entry routes the member Nexus serves on a
    // bare host (/, /app/chat, /app/chat/*) forward under the member's public
    // host — a non-app host falls through NEXUS-APP-HOST-S1 to the member Nexus
    // PWA default routes. Every other bare-handle path keeps proxying the
    // single pinned public app under its synthesized origin, so #38981/#38994
    // app-host semantics (e.g. session cookies staying bound to the serving
    // host) stay unchanged.
    const barePath = new URL(req.url).pathname;
    // 출처: #39024 — 회원 채팅 API 2종(/v1/chat/events, /v1/prompt/stream)도
    // bare 오리진에서 회원 Nexus 가 직접 받는다(SSE). 경로 집합은 위
    // bareWebChatNexusPath 분기와 같은 5종으로 유지한다.
    const bareNexusRoute = whole || (bareHit && bareWebChatNexusPath);
    const internalHost = bareNexusRoute
      ? publicHost
      : `${publicApp.app}.app.localhost`;
    if (!room?.host || !room.hostPublicKey) {
      if (room) fail(room, "public-host-offline");
      return new Response("Host unavailable", { status: 503 });
    }
    const localizedRefusals = options.trafficCap && "free" in options.trafficCap && (options.trafficCap.localizedRefusals === true || options.trafficCap.pacedHostFrames === true);
    const trafficRefusal = () => localizedRefusals
      ? relayTrafficRefusal(req.headers.get("accept"), req.headers.get("accept-language"))
      : new Response("Traffic limited", { status: 429 });
    const overCapKey = `app:${publicHost}`;
    const transportNow = options.trafficNowForTesting
      ? options.trafficNowForTesting()
      : Date.now();
    if (options.overCapTransportGuard) {
      const dropDecision = options.overCapTransportGuard.checkTransportDrop(
        overCapKey,
        transportNow,
      );
      if (dropDecision.blocked) {
        options.onOverCapTransportDrop?.(dropDecision);
        if (localizedRefusals) {
          const refusal = trafficRefusal();
          refusal.headers.set("Connection", "close");
          refusal.headers.set("X-Elanous-Transport-Reject", "over-cap");
          return refusal;
        }
        return new Response(null, {
          status: 429,
          headers: {
            Connection: "close",
            "X-Elanous-Transport-Reject": "over-cap",
          },
        });
      }
    }
    const pacedPublic = options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true;
    if (room.publicSlots >= MAX_PUBLIC_REQUESTS_PER_SERVER)
      return pacedPublic ? trafficRefusal() : new Response("Public request capacity reached", { status: 429 });
    const connectionId = randomUUID();
    const memberId = options.memberRequired
      ? resolveHostOwnerMemberId(serverId)
      : undefined;
    if (pacedPublic && (!memberId || pacedPublicStreams >= MAX_PACED_PUBLIC_STREAMS ||
        (pacedPublicStreamsByMember.get(memberId) ?? 0) >= MAX_PACED_PUBLIC_STREAMS_PER_MEMBER)) {
      return trafficRefusal();
    }
    room.publicSlots += 1;
    if (pacedPublic && memberId) {
      pacedPublicStreams += 1;
      pacedPublicStreamsByMember.set(memberId, (pacedPublicStreamsByMember.get(memberId) ?? 0) + 1);
    }
    let slotHeld = true;
    let requestBodyBytes = 0;
    let allocatedPending: PublicRequest | undefined;
    let allocatedClientId: number | undefined;
    const releaseSlot = () => {
      if (slotHeld) {
        slotHeld = false;
        if (allocatedPending) clearPublicLegacy(allocatedPending);
        if (allocatedClientId !== undefined) {
          room.hostFrameCredits.delete(allocatedClientId);
          finishSlowWait(memberId, `${serverId}:${allocatedClientId}:out`);
          finishSlowWait(memberId, `${serverId}:${allocatedClientId}:in`);
        }
        if (pacedPublic && memberId) {
          retainedPublicBodyBytes -= requestBodyBytes;
          const bodyLeft = (publicBodyBytesByMember.get(memberId) ?? 0) - requestBodyBytes;
          if (bodyLeft > 0) publicBodyBytesByMember.set(memberId, bodyLeft);
          else publicBodyBytesByMember.delete(memberId);
          pacedPublicStreams -= 1;
          const left = (pacedPublicStreamsByMember.get(memberId) ?? 1) - 1;
          if (left) pacedPublicStreamsByMember.set(memberId, left);
          else pacedPublicStreamsByMember.delete(memberId);
        }
        room.publicSlots = Math.max(0, room.publicSlots - 1);
        forgetTrafficConnection(connectionId);
      }
    };
    try {
      if (req.signal.aborted) {
        releaseSlot();
        return new Response("Request cancelled", { status: 499 });
      }
      const body = visitorBody ?? new Uint8Array(await req.arrayBuffer());
      if (pacedPublic && memberId) {
        requestBodyBytes = body.byteLength;
        retainedPublicBodyBytes += requestBodyBytes;
        publicBodyBytesByMember.set(memberId, (publicBodyBytesByMember.get(memberId) ?? 0) + requestBodyBytes);
        observeWaitingPeak();
      }
      if (req.signal.aborted) {
        releaseSlot();
        return new Response("Request cancelled", { status: 499 });
      }
      if (body.byteLength > MAX_MUX_FRAME_BYTES - 1024) {
        releaseSlot();
        return new Response("Request too large", { status: 413 });
      }
      const phoneResult = await createPhoneChannel(
        room.hostPublicKey,
        room.hostPublicKey,
      );
      if (req.signal.aborted) {
        releaseSlot();
        return new Response("Request cancelled", { status: 499 });
      }
      if (
        anonymousVisitorWrite &&
        (Date.now() >= Date.parse(visitorPolicy!.expiresAt) ||
          options.appKillSwitch?.isDown(publicApp.user, publicApp.app))
      ) {
        releaseSlot();
        return new Response("Visitor write unavailable", { status: 403 });
      }
      if (!phoneResult.ok) {
        releaseSlot();
        return new Response("Host unavailable", { status: 503 });
      }
      const phone = phoneResult.value;
      const clientId = room.nextId++;
      allocatedClientId = clientId;
      const streams = new MuxStreamState();
      const encoder = new MuxEncoder(streams);
      let resolve!: (response: Response) => void;
      const response = new Promise<Response>((done) => {
        resolve = done;
      });
      const requestTimeout = () => {
        room.publicRequests.delete(clientId);
        releaseSlot();
        if (room.host) sendControl(room.host, { type: "client-disconnected", clientId });
        resolve(new Response("The request timed out. Please try again.", { status: 504 }));
      };
      const requestTimeoutMs = options.publicRequestTimeoutMsForTesting ?? (pacedPublic ? 75_000 : 30_000);
      const pending: PublicRequest = {
        channel: phone.channel,
        decoder: new MuxDecoder(streams),
        resolve,
        timer: setTimeout(requestTimeout, requestTimeoutMs),
        publicHost,
        internalHost,
        memberId,
        connectionId,
        releaseSlot,
        trafficRefusal,
        cancelStream: () => {
          clearTimeout(pending.timer);
          room.publicRequests.delete(clientId);
          releaseSlot();
          if (room.host) sendControl(room.host, { type: "client-disconnected", clientId });
        },
        pacedPublic: !!pacedPublic,
      };
      pending.touchTimeout = () => {
        if (pending.streamController) return;
        clearTimeout(pending.timer);
        pending.timer = setTimeout(requestTimeout, requestTimeoutMs);
      };
      allocatedPending = pending;
      room.publicRequests.set(clientId, pending);
      req.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(pending.timer);
          room.publicRequests.delete(clientId);
          try { pending.streamController?.error(new Error("request cancelled")); } catch { /* already closed */ }
          releaseSlot();
          if (room.host)
            sendControl(room.host, { type: "client-disconnected", clientId });
          pending.resolve(new Response("Request cancelled", { status: 499 }));
        },
        { once: true },
      );
      if (req.signal.aborted) {
        clearTimeout(pending.timer);
        room.publicRequests.delete(clientId);
        releaseSlot();
        return new Response("Request cancelled", { status: 499 });
      }
      let trafficFailure: "limited" | "ledger-unavailable" | undefined;
      const ingressDeadline = Date.now() + 60_000;
      const send = async (bytes: Uint8Array, trafficClass: "text" | "bulk" = "bulk"): Promise<boolean> => {
        const targetHost = room.host;
        for (;;) {
          if (!targetHost || room.host !== targetHost || targetHost.readyState !== WebSocket.OPEN ||
              req.signal.aborted || room.publicRequests.get(clientId) !== pending) return false;
          if (pacedPublic && targetHost.data.pacedHostSlot && targetHost.getBufferedAmount() + bytes.byteLength + 36 > MAX_PACED_HOST_BUFFER - HOST_CONTROL_HEADROOM) {
            if (!monthlyPacing && Date.now() >= ingressDeadline) { trafficFailure = "limited"; return false; }
            if (monthlyPacing) pending.touchTimeout?.();
            recordSlowWait(memberId, `${serverId}:${clientId}:in`);
            // Leave room for control frames while the host's socket drains.
            await new Promise<void>(done => setTimeout(done, 250));
            continue;
          }
          if (monthlyPacing && memberId && meterFor(memberId) === trafficMeter &&
              options.trafficStore?.prepareUsage?.(memberId, Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000)) === false) {
            pending.touchTimeout?.();
            // Let the first member-server snapshot finish without refusing a legacy public request.
            await new Promise<void>(done => setTimeout(done, 250));
            continue;
          }
          const result = meterFor(memberId)?.charge(memberId, connectionId, bytes.byteLength, "ingress", trafficClass) ?? "allowed";
          if (result === "allowed") {
            finishSlowWait(memberId, `${serverId}:${clientId}:in`);
            room.bytes += bytes.byteLength;
            targetHost.send(encodeClientId(clientId, bytes));
            if (targetHost.data.pacedHostSlot) observeWaitingPeak();
            return true;
          }
          if (result !== "limited" || !pacedPublic || (!monthlyPacing && Date.now() >= ingressDeadline)) {
            trafficFailure = result === "ledger-unavailable" ? result : "limited";
            return false;
          }
          if (monthlyPacing) pending.touchTimeout?.();
          recordSlowWait(memberId, `${serverId}:${clientId}:in`);
          // Credit must refill before this frame can be sent without cutting the request.
          await new Promise<void>(done => setTimeout(done, 250));
        }
      };
      const forwardedHeaders = new Headers(req.headers);
      forwardedHeaders.delete("x-elanous-visitor-hash");
      forwardedHeaders.delete("x-forwarded-for");
      forwardedHeaders.delete("x-real-ip");
      const currentDay = Math.floor(Date.now() / 86_400_000);
      if (currentDay !== visitorDay) { visitorDay = currentDay; visitorSalt = randomBytes(32); }
      const address = visitorAddress(req, socket) || 'unknown';
      forwardedHeaders.set('x-elanous-visitor-hash', createHmac('sha256', visitorSalt)
        .update(JSON.stringify([normalizedHost, address])).digest('hex'));
      forwardedHeaders.delete("x-elanous-pacing-stream");
      const connectionTokens = (forwardedHeaders.get("connection") ?? "")
        .split(",")
        .map((token) => token.trim().toLowerCase())
        .filter((token) => /^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(token));
      for (const name of [
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        ...connectionTokens,
      ]) {
        forwardedHeaders.delete(name);
      }
      if (pacedPublic) forwardedHeaders.set("x-elanous-pacing-stream", "1");
      // 출처: #39024 — 허용된 회원 채팅 API 2경로(/v1/chat/events,
      // /v1/prompt/stream)는 회원 게이트가 소비한 Authorization 을 지우지
      // 않고 그대로 전달한다(회원 Nexus 의 checkAuth/SSE 구독이 원본 bearer
      // 를 다시 검증한다). 그 외 경로는 이전과 같이 지워 앱 백엔드로의
      // bearer 재생을 막는다.
      const bareChatApiRoute =
        bareNexusRoute &&
        (barePath === "/v1/chat/events" ||
          barePath === "/v1/prompt/stream" ||
          bareSessionStoreRead);
      if (
        memberGate.consumed.some(
          (credential) => credential.source === "authorization",
        ) &&
        !bareChatApiRoute
      )
        forwardedHeaders.delete("authorization");
      const relayProtocols = new Set(
        memberGate.consumed
          .filter((credential) => credential.source === "protocol")
          .map((credential) => credential.token),
      );
      if (relayProtocols.size) {
        const appProtocols = (
          forwardedHeaders.get("sec-websocket-protocol") ?? ""
        )
          .split(",")
          .map((value) => value.trim())
          .filter((value) => value && !relayProtocols.has(value));
        if (appProtocols.length)
          forwardedHeaders.set(
            "sec-websocket-protocol",
            appProtocols.join(", "),
          );
        else forwardedHeaders.delete("sec-websocket-protocol");
      }
      // An anonymous read consumes no member credential, so the consumed-only
      // stripping above cannot protect it. Never deliver audience credentials
      // (including cookies or protocol tokens) to a public application's host.
      if (!whole && (anonymousPublicRead || anonymousVisitorWrite || bareStaticAsset)) {
        for (const name of [
          "authorization",
          "cookie",
          "sec-websocket-protocol",
        ])
          forwardedHeaders.delete(name);
      }
      forwardedHeaders.set("host", internalHost);
      const requestOrigin = forwardedHeaders.get("origin");
      if (requestOrigin) {
        try {
          const parsedOrigin = new URL(requestOrigin);
          if (
            requestOrigin === parsedOrigin.origin &&
            parsedOrigin.origin === `https://${publicHost}`
          )
            forwardedHeaders.set("origin", `http://${internalHost}`);
        } catch {
          /* preserve malformed origins so the app-host rejects them */
        }
      }
      const opened = encoder.encode({
        streamId: 1,
        kind: "open",
        protocol: "http",
        method: req.method,
        path: `${new URL(req.url).pathname}${new URL(req.url).search}`,
        headers: Object.fromEntries(forwardedHeaders.entries()),
      });
      if (!opened.ok || !await send(phone.phonePublicKey, "text")) {
        clearTimeout(pending.timer);
        room.publicRequests.delete(clientId);
        releaseSlot();
        if (trafficFailure === "limited") {
          options.overCapTransportGuard?.recordOverCap429(
            overCapKey,
            options.trafficNowForTesting
              ? options.trafficNowForTesting()
              : Date.now(),
          );
        }
        if (trafficFailure === "limited") return trafficRefusal();
        return new Response("Bad gateway", { status: trafficFailure ? 503 : 502 });
      }
      const sendFrame = (
        frame: Parameters<typeof encoder.encode>[0],
      ): Promise<boolean> => {
        const encoded = encoder.encode(frame);
        if (!encoded.ok) return Promise.resolve(false);
        const sealed = phone.channel.seal(encoded.value);
        const contentType = req.headers.get("content-type") ?? "";
        const trafficClass = frame.kind !== "data" || /^(text\/|application\/json(?:;|$))/i.test(contentType) ? "text" : "bulk";
        return sealed.ok ? send(sealed.value, trafficClass) : Promise.resolve(false);
      };
      const sealedOpen = phone.channel.seal(opened.value);
      let forwarded = sealedOpen.ok && await send(sealedOpen.value, "text");
      if (forwarded && body.byteLength > 0) {
        const chunkSize = pacedPublic ? 16 * 1024 : body.byteLength;
        for (let offset = 0; offset < body.byteLength && forwarded; offset += chunkSize)
          forwarded = await sendFrame({ streamId: 1, kind: "data", data: body.subarray(offset, offset + chunkSize) });
      }
      if (forwarded) forwarded = await sendFrame({ streamId: 1, kind: "end" });
      if (!forwarded) {
        clearTimeout(pending.timer);
        room.publicRequests.delete(clientId);
        releaseSlot();
        if (room.host) sendControl(room.host, { type: "client-disconnected", clientId });
        if (trafficFailure === "limited") {
          options.overCapTransportGuard?.recordOverCap429(
            overCapKey,
            options.trafficNowForTesting
              ? options.trafficNowForTesting()
              : Date.now(),
          );
        }
        if (trafficFailure === "limited") return trafficRefusal();
        return new Response("Bad gateway", { status: trafficFailure ? 503 : 502 });
      }
      return response;
    } catch {
      if (allocatedClientId !== undefined) {
        const pending = room.publicRequests.get(allocatedClientId);
        if (pending) {
          clearTimeout(pending.timer);
          room.publicRequests.delete(allocatedClientId);
          try { pending.streamController?.error(new Error("relay request failed")); } catch { /* already closed */ }
          if (room.host) sendControl(room.host, { type: "client-disconnected", clientId: allocatedClientId });
        }
      }
      releaseSlot();
      return new Response("Bad gateway", { status: 502 });
    }
  };
  const browserOtp = options.memberRequired
    ? createBrowserOtpFeed()
    : undefined;
  const server = Bun.serve<SocketData>({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    maxRequestBodySize: MAX_MUX_FRAME_BYTES,
    // MK #109818 — Bun 기본 idleTimeout 은 10초: 소켓에 바이트가 오가지 않으면 연결을 끊는다.
    // bare 웹채팅의 SSE(조용한 /v1/chat/events · 첫 토큰이 늦는 /v1/prompt/stream)가 10초 넘게
    // 조용하면 브라우저가 «network error» 로 본다. Nexus 와 같은 Bun 최대값(255초)으로 맞춘다.
    // (WebSocket 은 별도 websocket.idleTimeout 이라 영향 없음.)
    idleTimeout: RELAY_HTTP_IDLE_TIMEOUT_SECONDS,
    async fetch(req, server) {
      const url = new URL(req.url);
      const isWebSocket =
        req.headers.get("upgrade")?.toLowerCase() === "websocket";
      const reqHost = (req.headers.get("host") ?? "")
        .trim()
        .toLowerCase()
        .replace(/:\d+$/, "")
        .replace(/\.$/, "");
      const isPublicAppTarget =
        Boolean(options.publicDomain) &&
        (customDomainRoutes.has(reqHost) ||
          Boolean(parsePublicAppHost(reqHost, options.publicDomain)));
      if (
        !isWebSocket &&
        !isPublicAppTarget &&
        url.pathname === OTP_RELAY_PATH
      ) {
        const serverId = url.searchParams.get("serverId");
        const owner = serverId && resolveHostOwnerMemberId(serverId);
        if (
          !browserOtp ||
          !serverId ||
          !owner ||
          !resolveTrustedHostKey(serverId)
        ) {
          return new Response(null, { status: 404 });
        }
        if (
          !req.headers.has("authorization") ||
          req.headers.has("sec-websocket-protocol")
        ) {
          return new Response(null, { status: 401 });
        }
        const gate = await memberAuthorized(req, serverId);
        if (
          gate.status !== "allowed" ||
          owner !== resolveHostOwnerMemberId(serverId)
        ) {
          return new Response(null, {
            status: gate.status === "busy" ? 429 : 401,
          });
        }
        return browserOtp.handle(req, JSON.stringify([serverId, owner]));
      }
      if (managedEnrollment && !isWebSocket && !isPublicAppTarget && url.pathname === "/v1/relay/host-revoke") {
        if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
        let raw: unknown;
        try {
          const reader = req.body?.getReader(); if (!reader) throw new Error();
          let size = 0; const chunks: Uint8Array[] = [];
          try { while (true) { const part = await reader.read(); if (part.done) break;
            size += part.value.length; if (size > enrollmentPolicy.maxBodyBytes) { await reader.cancel(); throw new Error(); } chunks.push(part.value);
          } } finally { reader.releaseLock(); }
          raw = JSON.parse(Buffer.concat(chunks).toString());
        } catch { return Response.json({ error: "invalid-request" }, { status: 400 }); }
        const result = managedEnrollment.revoke(raw);
        if (result.ok && result.serverId && !trustedHostKeys.has(result.serverId)) for (const ws of [...sockets]) {
          if (ws.data.serverId === result.serverId) { drop(ws); ws.close(1008, "computer revoked"); }
        }
        return Response.json({ revoked: result.ok }, { status: result.status, headers: { "cache-control": "no-store" } });
      }
      if (
        managedEnrollment &&
        !isWebSocket &&
        !isPublicAppTarget &&
        url.pathname === "/v1/relay/host-enroll"
      ) {
        if (req.method !== "POST") {
          return new Response("Method not allowed", { status: 405 });
        }
        const maxEnrollBytes = 8_192;
        const declaredLength = Number(req.headers.get("content-length") ?? 0);
        if (declaredLength > maxEnrollBytes || !req.body) {
          return new Response(JSON.stringify({ error: "invalid-request" }), {
            status: 400,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          });
        }
        const buf = new Uint8Array(await req.arrayBuffer());
        if (buf.byteLength === 0 || buf.byteLength > maxEnrollBytes) {
          return new Response(JSON.stringify({ error: "invalid-request" }), {
            status: 400,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(new TextDecoder().decode(buf));
        } catch {
          return new Response(JSON.stringify({ error: "invalid-request" }), {
            status: 400,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          });
        }
        const outcome = enrollManagedHost(parsed);
        if (!outcome.ok) {
          debug.log("relay.enroll", "host-enroll-rejected", {
            code: outcome.code,
          });
          return new Response(
            JSON.stringify({ error: outcome.code, reason: outcome.reason }),
            {
              status: outcome.status,
              headers: {
                "content-type": "application/json",
                "cache-control": "no-store",
              },
            },
          );
        }
        debug.log("relay.enroll", "host-enrolled", { outcome: "accepted" });
        return new Response(
          JSON.stringify({
            enrolled: true,
            serverId: outcome.serverId,
            ownerMemberId: outcome.ownerMemberId,
            user: outcome.user,
            app: outcome.app,
            expiresAt: outcome.expiresAt,
          }),
          {
            status: 201,
            headers: {
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          },
        );
      }
      if (options.publicDomain && !isWebSocket) return publicFetch(req, server.requestIP(req)?.address);
      if (options.outsideLines && isWebSocket && url.pathname === OUTSIDE_LINE_PATH) {
        const handle = outsideHandle(reqHost, options.publicDomain);
        // The page of the terminals and no other: another site cannot use a person's browser to get here.
        if (!handle || req.headers.get("origin") !== OUTSIDE_PAGE_ORIGIN) return new Response("forbidden", { status: 403 });
        const now = Date.now(), visitor = visitorAddress(req, server.requestIP(req)?.address) || "unknown";
        const serverId = options.wholeHost ? (handle === options.publicUserId ? options.wholeHost.terminals ?? options.publicServerId : undefined) : resolvePublicRoute(handle)?.serverId;
        const room = serverId ? rooms.get(serverId) : undefined;
        if (handle === COMMON_NAME) return publicNotFound();
        const verdict = !outsideCounter.come(visitor, now) ? "too-many"
          : !room?.host || !room.outsideDoor ? "not-open"
          : roomForOutside([...room.clients.values()].map((peer) => peer.data.outside)) ? "open" : "too-many";
        if (server.upgrade(req, { data: {
          role: "client", serverId: serverId ?? "", authenticated: false, lastSeen: now, tokens: BURST_BYTES, refillAt: now, connectionId: randomUUID(),
          // The bytes count for the owner of the computer, as every other line to it.
          memberId: options.memberRequired && serverId ? resolveHostOwnerMemberId(serverId) : undefined,
          outside: { visitor, handle, verdict, known: false },
        } })) return undefined;
        return new Response("upgrade required", { status: 426 });
      }
      if (url.pathname !== "/host" && url.pathname !== "/client") {
        return new Response("not found", { status: 404 });
      }
      const serverId = url.searchParams.get("serverId");
      if (!serverId || !/^[a-f0-9]{64}$/.test(serverId))
        return new Response("invalid serverId", { status: 400 });
      if (!resolveTrustedHostKey(serverId))
        return new Response("unknown serverId", { status: 403 });
      // A ticket is looked at only here, for one line to the computer that named it. A ticket nobody named is refused, never read as «no gate».
      const deviceTicket = options.deviceTickets && isWebSocket && url.pathname === "/client" ? offeredDeviceTicket(req) : undefined;
      const memberGate: MemberGate = deviceTicket === undefined ? await memberAuthorized(req, serverId)
        : useDeviceTicket(rooms.get(serverId)?.deviceTickets, deviceTicket, Date.now()) ? { status: "allowed", consumed: [] } : { status: "denied", consumed: [] };
      // (출처: #39104) 회원 서버 역할 서비스 토큰(ems_) — host 연결 심사용
      // 단일 시크릿을 상수시간 대조로만 인정한다. 이 자격은 회원 신원
      // (data.memberId)을 주지 않는다: «아무 회원의 핸들 핀 불리언 읽기»만
      // 넓어지고 public-handle-pin 쓰기는 emt_ 소유자 대조를 그대로 지나야
      // 한다. 공개 HTTP 회원 경로에는 효력이 없다(protocol 헤더 · host WS 만).
      const serviceCredentialToken =
        url.pathname === "/host" ? memberServiceCredential(req) : undefined;
      const memberServiceAuthorized =
        serviceCredentialToken !== undefined &&
        options.memberServiceToken !== undefined &&
        constantTimeTokenEqual(
          serviceCredentialToken,
          options.memberServiceToken,
        );
      // (출처: #106092) ⓑ — 결속 키는 ems_ 서비스 연결로만: 서비스 자격 없는
      // 연결(유효한 emt_ 포함)은 일반 호스트 슬롯으로도 fail-closed(403·4401).
      const memberServiceBound = memberServiceServerIds?.has(serverId) === true;
      if (memberServiceBound && !memberServiceAuthorized) {
        debug.log("relay.auth", "member-service-bound", {
          serverId,
          route: url.pathname,
        });
        if (!isWebSocket)
          return new Response("member service required", { status: 403 });
      }
      if (memberGate.status !== "allowed" && !memberServiceAuthorized) {
        debug.log("relay.auth", "member-denied", {
          serverId,
          route: url.pathname,
        });
        // (출처: #39104) ⓑ1 수리 — WS 업그레이드 요청은 HTTP 401 대신
        // 업그레이드를 완료해 open() 에서 닫힘 코드 401 로 끊는다
        // (클라이언트가 «회원 게이트 401» 을 WS 닫힘 코드로 관측 —
        // fail-closed). HTTP(비-WS) 요청은 기존 그대로 401/429 본문.
        if (!isWebSocket)
          return new Response(
            memberGate.status === "busy" ? "busy" : "unauthorized",
            { status: memberGate.status === "busy" ? 429 : 401 },
          );
      }
      if (!isWebSocket)
        return new Response("upgrade required", { status: 426 });
      const role = url.pathname === "/host" ? "host" : "client";
      const now = Date.now();
      if (
        !server.upgrade(req, {
          data: {
            role,
            serverId,
            authenticated: false,
            lastSeen: now,
            tokens: BURST_BYTES * (options.wholeHost && role === "host" ? relayCapacity.wholeHostTimes : 1),
            refillAt: now,
            memberId:
              options.memberRequired && memberGate.status === "allowed"
                ? // (출처: #39104) emt_ 소유자 자격이 소비된 연결만 회원 신원을
                  // 가진다 — 서비스(ems_) 단독 연결은 신원 없음(쓰기 0).
                  resolveHostOwnerMemberId(serverId)
                : undefined,
            // (출처: #39104) 회원 서버 서비스 자격 — 핀 읽기 게이트만 읽는다.
            memberService: memberServiceAuthorized || undefined,
            // (출처: #106092) ⓑ — 결속 키로 온 연결 표식(ems_ 없으면 open() 4401).
            memberServiceBound: memberServiceBound || undefined,
            ...(deviceTicket === undefined ? {} : { device: memberGate.status === "allowed" ? "admitted" as const : "refused" as const }),
            connectionId: randomUUID(),
            preferKorean: /^\s*ko(?:-|;|,|$)/i.test(req.headers.get("accept-language") ?? ""),
          },
        })
      ) {
        return new Response("upgrade required", { status: 426 });
      }
      return undefined;
    },
    websocket: {
      maxPayloadLength: MAX_FRAME_BYTES + 4,
      open(ws) {
        sockets.add(ws);
        const data = ws.data;
        if (data.outside && data.outside.verdict !== "open") {
          const busy = data.outside.verdict === "too-many";
          data.outside.timer = setTimeout(() => ws.close(busy ? TOO_MANY : NOT_OPEN, busy ? "too many" : "not open"), outsideLimits.not_open_ms); // wait-reason: the same wait for an unknown name, a sleeping computer and a closed door
          return;
        }
        // (출처: #39104) ⓑ1 수리 — 회원 게이트가 거부한 WS 연결(emt_·ems_
        // 모두 없음)은 업그레이드 완료 후 닫힘 코드 4401 로 끊는다(시험③
        // fail-closed 관측 · OP 마지막 1줄 401→4401). 게이트를 통과한 연결만
        // memberId 또는 memberService 를 가지므로 아래 조건은 «거부된
        // 연결»과 정확히 일치한다(busy 포함 → 401).
        // (출처: #106092) ⓑ — 결속 키는 ems_ 없으면 memberRequired 무관 4401.
        if (
          data.device === "refused" ||
          (options.memberRequired &&
            data.memberId === undefined &&
            data.memberService !== true) ||
          (data.memberServiceBound === true && data.memberService !== true)
        ) {
          ws.close(4401, "unauthorized");
          return;
        }
        const room = roomFor(data.serverId);
        if (data.role === "host") {
          // (출처: #39104) ⓑ1 수리 — 서비스 자격(ems_) 연결은 호스트 키
          // 연결 경로에서 분리한다: duplicate-host 검사·퇴거 대상이
          // 아니고 room.host 슬롯도 차지하지 않는다(auth 성공 시 아래
          // message() 에서 room.services 로 등록된다).
          if (!data.memberService && room.host) {
            fail(room, "duplicate-host");
            ws.close(1008, "host already connected");
            return;
          }
          data.challenge = randomBytes(32).toString("base64url");
          sendControl(ws, { type: "challenge", nonce: data.challenge });
        } else {
          // Lines from outside have room of their own: strangers never take the owner's.
          const lines = data.outside ? 0 : [...room.clients.values()].filter((peer) => !peer.data.outside).length;
          if (!room.host || lines >= MAX_CLIENTS_PER_SERVER) {
            fail(room, !room.host ? "host-offline" : "client-limit");
            ws.close(
              1008,
              !room.host ? "host offline" : "client limit reached",
            );
            return;
          }
          if (data.device === "admitted" && [...room.clients.values()].filter((peer) => peer.data.device === "admitted").length >= DEVICE_LINES_MOST) {
            fail(room, "device-limit");
            ws.close(1008, "device limit reached");
            return;
          }
          const paced = legacyMinutePacing || (options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true);
          if (paced && (!data.memberId || pacedSockets >= MAX_PACED_SOCKETS ||
              (pacedSocketsByMember.get(data.memberId) ?? 0) >= MAX_PACED_SOCKETS_PER_MEMBER)) {
            refusePausedIngress(ws); return;
          }
          if (paced && data.memberId) {
            data.pacedSocketSlot = true;
            pacedSockets += 1;
            pacedSocketsByMember.set(data.memberId, (pacedSocketsByMember.get(data.memberId) ?? 0) + 1);
          }
          const id = room.nextId++;
          data.clientId = id;
          data.authenticated = true;
          room.clients.set(id, ws);
          if (data.outside) {
            const line = data.outside;
            line.waits = true; outsideCounter.wait(line.visitor);
            line.timer = setTimeout(() => { if (!line.known) ws.close(4401, "closed"); }, outsideLimits.finger_ms); // wait-reason: nobody holds a place without a finger
            sendControl(room.host, { type: "client-connected", clientId: id, outside: line.handle });
            return;
          }
          sendControl(ws, paced && !legacyMinutePacing ? { type: "connected", clientId: id, capabilities: ["client-frame-credit-v1"] } : { type: "connected", clientId: id });
          sendControl(room.host, data.device === "admitted" ? { type: "client-connected", clientId: id, device: true } : { type: "client-connected", clientId: id });
        }
        if (!data.authenticated)
          data.authTimer = setTimeout(
            () => ws.close(1008, "authentication timeout"),
            AUTH_TIMEOUT_MS,
          );
      },
      message(ws, message) {
        const data = ws.data;
        if (data.outside && data.outside.verdict !== "open") return;
        const room = rooms.get(data.serverId);
        if (!room) {
          ws.close(1008, "room missing");
          return;
        }
        data.lastSeen = Date.now();
        if (!data.authenticated) {
          if (data.role !== "host" || typeof message !== "string") {
            fail(room, "invalid-auth");
            ws.close(1008, "authentication required");
            return;
          }
          let auth: unknown;
          try {
            auth = JSON.parse(message);
          } catch {
            /* reject below */
          }
          const value = auth as
            | { type?: unknown; publicKey?: unknown; signature?: unknown }
            | undefined;
          const key =
            typeof value?.publicKey === "string"
              ? decodeKey(value.publicKey)
              : undefined;
          const signature =
            typeof value?.signature === "string" &&
            /^[A-Za-z0-9_-]{86}$/.test(value.signature)
              ? Buffer.from(value.signature, "base64url")
              : undefined;
          const expected = resolveTrustedHostKey(data.serverId);
          let valid = false;
          if (
            value?.type === "auth" &&
            key &&
            signature?.length === 64 &&
            data.challenge &&
            value.publicKey === expected
          ) {
            try {
              valid = verify(
                null,
                challengeMessage(data.serverId, data.challenge),
                createPublicKey({
                  key: Buffer.concat([ED25519_SPKI_PREFIX, key]),
                  format: "der",
                  type: "spki",
                }),
                signature,
              );
            } catch {
              /* invalid public key */
            }
          }
          // (출처: #39104) ⓑ1 수리 — 서비스 자격(ems_) 연결은 호스트 슬롯
          // 경쟁자가 아니므로 «이미 다른 호스트가 슬롯에 있다»는 사실만으로
          // auth 를 끊지 않는다(서명 검증 자체는 그대로 엄격하다).
          if (
            !valid ||
            (!data.memberService && room.host && room.host !== ws)
          ) {
            fail(room, "invalid-auth");
            ws.close(1008, "invalid host signature");
            return;
          }
          const hostPacing = (legacyMinutePacing || (options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true)) && !data.memberService;
          if (hostPacing && (!data.memberId || pacedHosts >= MAX_PACED_HOST_SLOTS ||
              (pacedHostsByMember.get(data.memberId) ?? 0) >= MAX_PACED_HOSTS_PER_MEMBER)) {
            refusePausedIngress(ws); return;
          }
          if (hostPacing && data.memberId) {
            data.pacedHostSlot = true;
            pacedHosts += 1;
            pacedHostsByMember.set(data.memberId, (pacedHostsByMember.get(data.memberId) ?? 0) + 1);
          }
          data.authenticated = true;
          data.challenge = undefined;
          if (data.authTimer) clearTimeout(data.authTimer);
          if (data.memberService) {
            // (출처: #39104) ⓑ1 수리 — auth 성공한 서비스 연결은
            // room.host 가 아니라 room.services 에 등록한다. host 슬롯과
            // hostPublicKey 는 전혀 건드리지 않는다(덮어쓰기 방어).
            room.services.add(ws);
          } else {
            room.host = ws;
            room.hostPublicKey = undefined;
          }
          const hostFramePacing = options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true;
          const capabilities = [
            ...(options.publicDomain ? ["public-http-v1"] : []),
            ...(hostFramePacing && !data.memberService ? ["host-frame-credit-v1"] : []),
            ...(monthlyPacing && !data.memberService ? ["monthly-pacing-v1"] : []),
            ...(options.deviceTickets && !data.memberService ? [DEVICE_TICKETS_CAPABILITY] : []),
            ...(options.outsideLines && !data.memberService ? [OUTSIDE_LINE_CAPABILITY] : []),
          ];
          sendControl(ws, capabilities.length ? { type: "authenticated", capabilities } : { type: "authenticated" });
          if (monthlyPacing && !data.memberService && data.memberId && !listedOwnerIds.has(data.memberId)) {
            const endsAt = trafficMeter?.slowUntil(data.memberId);
            if (endsAt) sendControl(ws, { type: "relay-traffic-state", state: "slow", endsAt });
          }
          return;
        }
        if (typeof message === "string") {
          if (data.role === "client" && data.clientId !== undefined && options.trafficCap &&
              "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true && message.length <= 512) {
            let request: { type?: unknown; bytes?: unknown; requestId?: unknown; trafficClass?: unknown } = {};
            try { request = JSON.parse(message); } catch { /* existing control path rejects malformed input */ }
            if (request.type === "client-frame-credit-cancel") {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              if (typeof request.requestId === "string" && data.inboundCredit?.requestId === request.requestId)
                data.inboundCredit = undefined;
              return;
            }
            if (request.type === "client-frame-credit") {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              const length = request.bytes;
              const requestId = request.requestId;
              if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 1 || length > MAX_FRAME_BYTES ||
                  typeof requestId !== "string" || !/^[a-f0-9-]{36}$/.test(requestId)) {
                ws.close(1008, "invalid traffic credit request"); return;
              }
              if (data.inboundCredit || !room.host) {
                sendControl(ws, { type: "client-frame-credit-result", requestId, status: "unavailable" }); return;
              }
              const trafficClass = request.trafficClass === "text" ? "text" : "bulk";
              const result = meterFor(data.memberId)?.charge(data.memberId, data.connectionId, length, "ingress", trafficClass) ?? "allowed";
              const status = result === "allowed" ? "granted" : result === "limited" ? "wait" : "unavailable";
              const slowKey = `${data.serverId}:${data.clientId}:in`;
              if (status === "wait") recordSlowWait(data.memberId, slowKey);
              else finishSlowWait(data.memberId, slowKey);
              if (status === "granted") data.inboundCredit = { bytes: length, trafficClass, requestId,
                minute: Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000) };
              sendControl(ws, { type: "client-frame-credit-result", requestId, status });
              return;
            }
          }
          if (room.host === ws && options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true && message.length <= 512) {
            let request: { type?: unknown; clientId?: unknown; bytes?: unknown; requestId?: unknown; trafficClass?: unknown } = {};
            try { request = JSON.parse(message); } catch { /* existing control path handles malformed input */ }
            if (request.type === "host-frame-credit-cancel") {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              if (typeof request.clientId === "number" && Number.isInteger(request.clientId) &&
                  typeof request.requestId === "string" && room.hostFrameCredits.get(request.clientId)?.requestId === request.requestId)
                room.hostFrameCredits.delete(request.clientId);
              return;
            }
            if (request.type === "host-frame-credit") {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              const id = request.clientId;
              const length = request.bytes;
              const requestId = request.requestId;
              if (!Number.isInteger(id) || typeof id !== "number" || typeof length !== "number" ||
                  !Number.isSafeInteger(length) || length < 1 || length > MAX_FRAME_BYTES ||
                  typeof requestId !== "string" || !/^[a-f0-9-]{36}$/.test(requestId)) {
                ws.close(1008, "invalid traffic credit request"); return;
              }
              const client = room.clients.get(id);
              const pending = room.publicRequests.get(id);
              if ((!client && !pending) || room.hostFrameCredits.has(id)) {
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "unavailable" }); return;
              }
              if (client?.data.outboundWait || pending?.outboundWait) {
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "wait" }); return;
              }
              if (client && length + 32 > MAX_PACED_SOCKET_BUFFER) {
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "unavailable" }); return;
              }
              if (client && client.getBufferedAmount() + length + 32 > MAX_PACED_SOCKET_BUFFER) {
                recordSlowWait(client.data.memberId, `${data.serverId}:${id}:out`);
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "wait" }); return;
              }
              if (pending?.streamController && length > MAX_PACED_PUBLIC_FRAME_BYTES) {
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "unavailable" }); return;
              }
              const memberId = client ? client.data.memberId : pending?.memberId;
              const slowKey = `${data.serverId}:${id}:out`;
              if (pending?.streamController && (pending.streamController.desiredSize ?? 0) <= 0) {
                recordSlowWait(memberId, slowKey);
                sendControl(ws, { type: "host-frame-credit-result", requestId, status: "wait" }); return;
              }
              const connectionId = client ? client.data.connectionId : (pending?.connectionId ?? "");
              const trafficClass = request.trafficClass === "text" ? "text" : "bulk";
              const result = meterFor(memberId)?.charge(memberId, connectionId, length, "egress", trafficClass) ?? "allowed";
              const status = result === "allowed" ? "granted" : result === "limited" ? "wait" : "unavailable";
              if (monthlyPacing && pending && status === "wait") pending.touchTimeout?.();
              if (status === "wait") recordSlowWait(memberId, slowKey);
              else finishSlowWait(memberId, slowKey);
              if (status === "granted") room.hostFrameCredits.set(id, {
                bytes: length, trafficClass, requestId, minute: Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000),
              });
              sendControl(ws, { type: "host-frame-credit-result", requestId, status });
              return;
            }
          }
          if (options.outsideLines && room.host === ws && message.length <= 256 && message.includes('"outside-')) {
            let value: Parameters<typeof readOutsideSaid>[0] = {};
            try { value = JSON.parse(message) ?? {}; } catch { /* the existing control path handles malformed input */ }
            const said = readOutsideSaid(value);
            if (said) {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              if (said.kind === "door") {
                room.outsideDoor = said.on;
                if (!said.on) for (const peer of [...room.clients.values()]) if (peer.data.outside) peer.close(1000, "closed");
                return;
              }
              // A computer speaks here about the lines from outside only, not about its owner's.
              const peer = room.clients.get(said.clientId), line = peer?.data.outside;
              if (!peer || !line) return;
              if (said.kind === "close") { peer.close(said.code, "closed"); return; }
              if (line.waits) { line.waits = false; line.known = true; clearTimeout(line.timer); line.timer = undefined; outsideCounter.done(line.visitor); outsideCounter.opened(line.visitor); }
              return;
            }
          }
          if (options.deviceTickets && room.host === ws && message.length <= 4_096) {
            let value: { type?: unknown; tickets?: unknown; clientId?: unknown } = {};
            try { value = JSON.parse(message) ?? {}; } catch { /* the existing control path handles malformed input */ }
            if (value.type === "device-tickets" || value.type === "device-line-close") {
              if (!capacity(ws, Buffer.byteLength(message))) { ws.close(1008, "rate limit exceeded"); return; }
              if (value.type === "device-tickets") {
                const tickets = readDeviceTickets(value.tickets, Date.now());
                if (!tickets) { fail(room, "device-tickets"); return; }
                room.deviceTickets = tickets;
                sendControl(ws, { type: "device-tickets-accepted", count: tickets.size });
                return;
              }
              // A computer may close the lines of its devices, not those of its owner.
              const line = typeof value.clientId === "number" ? room.clients.get(value.clientId) : undefined;
              if (line?.data.device === "admitted") line.close(1000, "closed by the computer");
              return;
            }
          }
          // (출처: #39104) ⓑ1 수리 — app-control 프레임은 공개 도메인 relay
          // 뿐 아니라 앱 등록·핀 원장(autoAppRegistration)을 운영하는 relay
          // 에서도 유효하다. #39104 실경로 시험은 publicDomain 없이
          // host WS 챌린지·서명만으로 질의·쓰기를 왕복한다.
          if (
            data.role === "host" &&
            (options.publicDomain || options.autoAppRegistration)
          ) {
            if (message.length > 4_096) {
              ws.close(1009, "host control too large");
              return;
            }
            let value: {
              type?: unknown;
              publicKey?: unknown;
              requestId?: unknown;
              registration?: unknown;
            };
            try {
              value = JSON.parse(message) as typeof value;
            } catch {
              value = {};
            }
            const publicKey =
              typeof value.publicKey === "string"
                ? decodeKey(value.publicKey)
                : undefined;
            // (출처: #39104) ⓑ1 수리 — 서비스 자격(ems_) 연결 전용 app-control
            // 분기: 서비스 연결은 room.host 슬롯이 아니므로 아래 일반 호스트
            // 분기들(room.host === ws)에 들어갈 수 없다. public-handle-pin-query
            // 만 queryHandlePinByMember(회원별 원장 읽기)로 회답하고,
            // public-handle-pin · public-app-register/unregister 등 그 밖의
            // 프레임은 전부 rejected 로 돌려보낸다(서비스 자격 쓰기 0).
            // host-public-key 프레임은 무시한다(회신 없음) — 서비스 연결의
            // room.hostPublicKey 덮어쓰기 방어.
            if (data.memberService === true) {
              if (value.type === "host-public-key") return;
              if (
                options.autoAppRegistration?.queryHandlePinByMember &&
                typeof value.requestId === "string" &&
                /^[a-f0-9-]{36}$/.test(value.requestId) &&
                value.type === "public-handle-pin-query" &&
                value.registration &&
                typeof (value.registration as { user?: unknown }).user ===
                  "string" &&
                typeof (value.registration as { memberId?: unknown })
                  .memberId === "string"
              ) {
                void Promise.resolve()
                  .then(() =>
                    options.autoAppRegistration!.queryHandlePinByMember!(
                      value.registration as { user: string; memberId: string },
                    ),
                  )
                  .then(
                    (pinned) => {
                      sendControl(ws, {
                        type: "public-app-accepted",
                        requestId: value.requestId,
                        // (출처: #39104) 회답은 불리언 하나만 나간다.
                        result: pinned === true,
                      });
                    },
                    () => {
                      sendControl(ws, {
                        type: "public-app-rejected",
                        requestId: value.requestId,
                      });
                    },
                  );
                return;
              }
              // (출처: #39104) 그 밖의 서비스 프레임 — 쓰기 전부 rejected.
              if (
                typeof value.requestId === "string" &&
                /^[a-f0-9-]{36}$/.test(value.requestId)
              ) {
                sendControl(ws, {
                  type: "public-app-rejected",
                  requestId: value.requestId,
                });
                return;
              }
              fail(room, "plaintext-data");
              ws.close(1003, "binary ciphertext required");
              return;
            }
            if (
              value.type === "host-public-key" &&
              publicKey &&
              serverIdFromPublicKey(publicKey) === data.serverId
            ) {
              room.hostPublicKey = publicKey;
              sendControl(ws, { type: "host-public-key-accepted" });
              return;
            }
            if (
              options.autoAppRegistration &&
              room.host === ws &&
              room.hostPublicKey &&
              typeof value.requestId === "string" &&
              /^[a-f0-9-]{36}$/.test(value.requestId) &&
              (value.type === "public-app-register" ||
                value.type === "public-app-unregister")
            ) {
              const ownerId = resolveHostOwnerMemberId(data.serverId);
              if (!ownerId || data.memberId !== ownerId) {
                sendControl(ws, {
                  type: "public-app-rejected",
                  requestId: value.requestId,
                });
                return;
              }
              void Promise.resolve()
                .then(() =>
                  value.type === "public-app-register"
                    ? options.autoAppRegistration!.register(
                        data.serverId,
                        ownerId,
                        value.registration as AutoPublicAppRegistration,
                      )
                    : options.autoAppRegistration!.unregister(
                        data.serverId,
                        ownerId,
                        value.registration as Pick<
                          AutoPublicAppRegistration,
                          "user" | "app" | "deploymentId" | "grantId"
                        >,
                      ),
                )
                .then(
                  () => {
                    sendControl(ws, {
                      type: "public-app-accepted",
                      requestId: value.requestId,
                    });
                  },
                  () => {
                    sendControl(ws, {
                      type: "public-app-rejected",
                      requestId: value.requestId,
                    });
                  },
                );
              return;
            }
            // OP #105017 ⓐ①③ — 회원 서버의 «핀 읽기» 질의. 서비스 자격은 핀
            // 쓰기와 같은 신뢰 채널(host 챌린지 서명 + emt_ 회원 토큰 →
            // data.memberId)이고, 응답은 «핸들 H · 회원 M · 지금 살아 있는 인증
            // 호스트 핀» 불리언만 나간다. 위조(memberId ≠ owner)·남의 핸들은
            // 거부되고, 회원 서버는 거부를 false 로 해석한다(fail-closed ②).
            // An authenticated host may ask before claims support is configured. Reject
            // this known control without dropping the host's otherwise usable tunnel.
            if (
              value.type === "public-handle-claims-query" &&
              room.host === ws &&
              typeof value.requestId === "string" &&
              /^[a-f0-9-]{36}$/.test(value.requestId) &&
              !options.autoAppRegistration?.queryHandleClaims
            ) {
              sendControl(ws, {
                type: "public-app-rejected",
                requestId: value.requestId,
              });
              return;
            }
            if (
              options.autoAppRegistration?.queryHandleClaims &&
              room.host === ws &&
              typeof value.requestId === "string" &&
              /^[a-f0-9-]{36}$/.test(value.requestId) &&
              value.type === "public-handle-claims-query"
            ) {
              const ownerId = resolveHostOwnerMemberId(data.serverId);
              if (!ownerId || data.memberId !== ownerId) {
                sendControl(ws, {
                  type: "public-app-rejected",
                  requestId: value.requestId,
                });
                return;
              }
              void Promise.resolve()
                .then(async () => {
                  const token = (value.registration as { token?: unknown } | undefined)?.token;
                  if (!options.readCurrentHandle || token === undefined) return options.autoAppRegistration!.queryHandleClaims!(data.serverId, ownerId);
                  if (typeof token !== "string") throw new Error("claim verification unavailable");
                  const member = await options.validateMemberToken!(token, data.serverId);
                  if (member?.memberId !== ownerId) throw new Error("claim verification refused");
                  const handle = await options.readCurrentHandle(token, data.serverId);
                  if (room.host !== ws || resolveHostOwnerMemberId(data.serverId) !== ownerId) throw new Error("host changed");
                  return handle ? [{ handle, memberId: ownerId }] : [];
                })
                .then(
                  (handles) =>
                    sendControl(ws, {
                      type: "public-app-accepted",
                      requestId: value.requestId,
                      // 인증 호스트 소유 회원 몫 (handle, memberId) 쌍만 내려보낸다.
                      result: handles,
                    }),
                  () =>
                    sendControl(ws, {
                      type: "public-app-rejected",
                      requestId: value.requestId,
                    }),
                );
              return;
            }
            if (managedEnrollment && room.host === ws && value.type === "public-handle-pin-query" &&
              typeof value.requestId === "string" && /^[a-f0-9-]{36}$/.test(value.requestId)) {
              const host = managedEnrollment.getHost(data.serverId);
              if (host && !trustedHostKeys.has(data.serverId)) {
                const registration = value.registration as { user?: unknown; memberId?: unknown } | undefined;
                sendControl(ws, { type: "public-app-accepted", requestId: value.requestId,
                  result: registration?.user === host.user && registration?.memberId === host.ownerMemberId && data.memberId === host.ownerMemberId });
                return;
              }
            }
            if (
              options.autoAppRegistration?.queryHandlePin &&
              room.host === ws &&
              // (출처: #39104) ⓑ1 수리 — 질의 회답은 불리언 하나뿐인 제어면
              // 읽기다: hostPublicKey 전제를 떼고 호스트 슬롯 인증
              // (room.host === ws)을 자격으로 삼는다. 시험②·실경로는
              // host-public-key 프레임 없이 rejected/accepted 를 기대한다.
              typeof value.requestId === "string" &&
              /^[a-f0-9-]{36}$/.test(value.requestId) &&
              value.type === "public-handle-pin-query" &&
              value.registration &&
              typeof (value.registration as { user?: unknown }).user ===
                "string" &&
              typeof (value.registration as { memberId?: unknown }).memberId ===
                "string"
            ) {
              const ownerId = resolveHostOwnerMemberId(data.serverId);
              const claimedMemberId = (
                value.registration as { memberId: string }
              ).memberId;
              if (
                !ownerId ||
                data.memberId !== ownerId ||
                claimedMemberId !== ownerId
              ) {
                sendControl(ws, {
                  type: "public-app-rejected",
                  requestId: value.requestId,
                });
                return;
              }
              void Promise.resolve()
                .then(() =>
                  options.autoAppRegistration!.queryHandlePin!(
                    data.serverId,
                    ownerId,
                    value.registration as { user: string; memberId: string },
                  ),
                )
                .then(
                  (pinned) => {
                    sendControl(ws, {
                      type: "public-app-accepted",
                      requestId: value.requestId,
                      // OP #105017 ① — 불리언만 내려보낸다.
                      result: pinned === true,
                    });
                  },
                  () => {
                    sendControl(ws, {
                      type: "public-app-rejected",
                      requestId: value.requestId,
                    });
                  },
                );
              return;
            }
            if (
              options.autoAppRegistration?.pinHandle &&
              room.host === ws &&
              // (출처: #39104) ⓑ1 수리 — 핀 쓰기 자격도 호스트 슬롯 인증
              // (room.host === ws + emt_ 소유자 대조)으로 충분하다.
              // hostPublicKey 전제를 유지하면 host-public-key 프레임 없는
              // 실경로 호스트의 쓰기가 전부 잘려 나간다(시험①②).
              typeof value.requestId === "string" &&
              /^[a-f0-9-]{36}$/.test(value.requestId) &&
              value.type === "public-handle-pin" &&
              value.registration &&
              typeof (value.registration as { user?: unknown }).user ===
                "string" &&
              typeof (value.registration as { memberId?: unknown }).memberId ===
                "string"
            ) {
              const ownerId = resolveHostOwnerMemberId(data.serverId);
              const claimedMemberId = (
                value.registration as {
                  memberId: string;
                }
              ).memberId;
              if (
                !ownerId ||
                data.memberId !== ownerId ||
                claimedMemberId !== ownerId
              ) {
                sendControl(ws, {
                  type: "public-app-rejected",
                  requestId: value.requestId,
                });
                return;
              }
              const pinCount = pendingHandlePinCounts.get(data.serverId) ?? 0;
              if (pinCount >= MAX_PUBLIC_REQUESTS_PER_SERVER) {
                sendControl(ws, { type: "public-app-rejected", requestId: value.requestId });
                return;
              }
              pendingHandlePinCounts.set(data.serverId, pinCount + 1);
              const previousPin = pendingHandlePins.get(data.serverId) ?? Promise.resolve();
              const pendingPin = previousPin.catch(() => {}).then(async () => {
                  const registration = value.registration as { user: string; memberId: string; token?: unknown };
                  const input = { user: registration.user, memberId: registration.memberId };
                  // A computer that is not updated yet sends no token; it keeps the older check against the claim file.
                  if (!options.verifyCurrentHandle || registration.token === undefined) return options.autoAppRegistration!.pinHandle!(data.serverId, ownerId, input);
                  if (typeof registration.token !== "string" || !options.autoAppRegistration!.pinVerifiedHandle) throw new Error("claim verification unavailable");
                  const member = await options.validateMemberToken!(registration.token, data.serverId);
                  if (member?.memberId !== ownerId || !(await options.verifyCurrentHandle(registration.token, data.serverId, input.user)))
                    throw new Error("claim verification refused");
                  if (room.host !== ws || resolveHostOwnerMemberId(data.serverId) !== ownerId) throw new Error("host changed");
                  return options.autoAppRegistration!.pinVerifiedHandle!(data.serverId, ownerId, input);
                });
              pendingHandlePins.set(data.serverId, pendingPin);
              void pendingPin.then(
                  () => {
                    sendControl(ws, {
                      type: "public-app-accepted",
                      requestId: value.requestId,
                    });
                  },
                  () => {
                    sendControl(ws, {
                      type: "public-app-rejected",
                      requestId: value.requestId,
                    });
                  },
                ).finally(() => {
                  if (pendingHandlePins.get(data.serverId) === pendingPin) pendingHandlePins.delete(data.serverId);
                  const remaining = (pendingHandlePinCounts.get(data.serverId) ?? 1) - 1;
                  if (remaining) pendingHandlePinCounts.set(data.serverId, remaining);
                  else pendingHandlePinCounts.delete(data.serverId);
                });
              return;
            }
          }
          fail(room, "plaintext-data");
          ws.close(1003, "binary ciphertext required");
          return;
        }
        const bytes = new Uint8Array(message);
        if (
          bytes.length > MAX_FRAME_BYTES + (data.role === "host" ? 4 : 0) ||
          bytes.length < (data.role === "host" ? 5 : 1)
        ) {
          fail(room, "invalid-frame");
          ws.close(1009, "invalid frame size");
          return;
        }
        if (!capacity(ws, bytes.length)) {
          fail(room, "rate-limit");
          ws.close(1008, "rate limit exceeded");
          return;
        }
        if (data.role === "client") {
          if (!room.host || data.clientId === undefined) {
            ws.close(1012, "host offline");
            return;
          }
          const credit = data.inboundCredit;
          data.inboundCredit = undefined;
          const pacing = legacyMinutePacing || (options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true);
          if (pacing && data.inboundWait) {
            if (!waitForIngress(ws, bytes, credit)) refusePausedIngress(ws);
            return;
          }
          if (pacing && room.host.data.pacedHostSlot && room.host.getBufferedAmount() + bytes.byteLength + 36 > MAX_PACED_HOST_BUFFER - HOST_CONTROL_HEADROOM) {
            if (!waitForIngress(ws, bytes, credit)) refusePausedIngress(ws);
            return;
          }
          const minute = Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000);
          const traffic = credit && credit.bytes === bytes.length && credit.minute === minute
            ? "allowed" : meterFor(data.memberId)?.charge(
              data.memberId, data.connectionId, bytes.length, "ingress", credit?.trafficClass ?? "bulk",
            );
          if (traffic && traffic !== "allowed") {
            if (traffic === "limited" && pacing) {
              const limits = options.trafficCap && "free" in options.trafficCap ? options.trafficCap.free : undefined;
              // A frame larger than the entire minute allowance can never be resumed.
              // Preserve the policy-violation close rather than reporting temporary congestion.
              if (limits && (bytes.byteLength > limits.memberBytesPerMinute || bytes.byteLength > limits.connectionBytesPerMinute)) {
                fail(room, "traffic-cap");
                ws.close(1008, "traffic limited");
                return;
              }
              if (waitForIngress(ws, bytes, credit)) return;
              refusePausedIngress(ws);
              return;
            }
            fail(
              room,
              traffic === "ledger-unavailable"
                ? "traffic-ledger"
                : "traffic-cap",
            );
            ws.close(
              traffic === "ledger-unavailable" ? 1011 : 1008,
              traffic === "ledger-unavailable"
                ? "usage ledger unavailable"
                : "traffic limited",
            );
            return;
          }
          room.bytes += bytes.length;
          room.host.send(encodeClientId(data.clientId, bytes));
          if (room.host.data.pacedHostSlot) observeWaitingPeak();
        } else {
          if (room.host !== ws) {
            ws.close(1008, "host replaced");
            return;
          }
          const clientId = new DataView(
            bytes.buffer,
            bytes.byteOffset,
            4,
          ).getUint32(0, false);
          const client = room.clients.get(clientId);
          const pending = room.publicRequests.get(clientId);
          if (!client && !pending) {
            fail(room, "unknown-client");
            return;
          }
          const credit = room.hostFrameCredits.get(clientId);
          if (credit) room.hostFrameCredits.delete(clientId);
          const pacingHost = legacyMinutePacing || (options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames === true);
          if (pacingHost && pending?.outboundWait) {
            if (!waitForPublicLegacy(room, ws, clientId, pending, bytes.subarray(4), credit)) refusePublicLegacy(room, ws, clientId, pending);
            return;
          }
          if (pacingHost && client && (client.data.outboundWait || client.getBufferedAmount() + bytes.length - 4 + 32 > MAX_PACED_SOCKET_BUFFER)) {
            if (!waitForLegacyOutbound(client, ws, bytes.subarray(4), credit)) refusePausedIngress(client);
            return;
          }
          if (options.trafficCap && "free" in options.trafficCap && options.trafficCap.pacedHostFrames &&
              pending?.streamController && ((pending.streamController.desiredSize ?? 0) <= 0 || bytes.length - 4 > MAX_PACED_PUBLIC_FRAME_BYTES)) {
            if (!waitForPublicLegacy(room, ws, clientId, pending, bytes.subarray(4), credit)) refusePublicLegacy(room, ws, clientId, pending);
            return;
          }
          const currentMinute = Math.floor((options.trafficNowForTesting?.() ?? Date.now()) / 60_000);
          const traffic = credit && credit.bytes === bytes.length - 4 && credit.minute === currentMinute
            ? "allowed" : meterFor(client ? client.data.memberId : pending?.memberId)?.charge(
              client ? client.data.memberId : pending?.memberId,
              client ? client.data.connectionId : (pending?.connectionId ?? ""),
              bytes.length - 4,
              "egress",
              credit?.trafficClass ?? "bulk",
            );
          if (traffic && traffic !== "allowed") {
            if (traffic === "limited" && pacingHost && client) {
              if (!waitForLegacyOutbound(client, ws, bytes.subarray(4), credit)) refusePausedIngress(client);
              return;
            }
            if (traffic === "limited" && pacingHost && pending) {
              if (!waitForPublicLegacy(room, ws, clientId, pending, bytes.subarray(4), credit)) refusePublicLegacy(room, ws, clientId, pending);
              return;
            }
            fail(
              room,
              traffic === "ledger-unavailable"
                ? "traffic-ledger"
                : "traffic-cap",
            );
            if (pending) {
              clearTimeout(pending.timer);
              room.publicRequests.delete(clientId);
              try { pending.streamController?.error(new Error("relay traffic unavailable")); } catch { /* already closed */ }
              pending.releaseSlot();
              if (traffic !== "ledger-unavailable") {
                options.overCapTransportGuard?.recordOverCap429(
                  `app:${pending.publicHost}`,
                  options.trafficNowForTesting
                    ? options.trafficNowForTesting()
                    : Date.now(),
                );
              }
              pending.resolve(traffic === "ledger-unavailable"
                ? new Response("Bad gateway", { status: 503 })
                : pending.trafficRefusal());
            } else
              client?.close(
                traffic === "ledger-unavailable" ? 1011 : 1008,
                traffic === "ledger-unavailable"
                  ? "usage ledger unavailable"
                  : "traffic limited",
              );
            return;
          }
          room.bytes += bytes.length - 4;
          if (client) {
            if (client.data.pacedSocketSlot && client.getBufferedAmount() + bytes.length - 4 + 32 > MAX_PACED_SOCKET_BUFFER) {
              // A sender that does not honor credit cannot be allowed to fill the relay.
              refusePausedIngress(client);
              return;
            }
            client.send(bytes.subarray(4));
            if (client.data.pacedSocketSlot) observeWaitingPeak();
            return;
          }
          if (!pending) return;
          deliverPublicFrame(room, ws, clientId, pending, bytes.subarray(4));
        }
      },
      pong(ws) {
        ws.data.lastSeen = Date.now();
      },
      close(ws) {
        drop(ws);
      },
    },
  });
  const enrollmentExpiry = managedEnrollment ? setInterval(() => {
    const live = managedEnrollment.liveServerIds();
    for (const ws of [...sockets]) if (!trustedHostKeys.has(ws.data.serverId) && !live.has(ws.data.serverId)) {
      drop(ws); ws.close(1008, "host enrollment expired");
    }
  }, enrollmentPolicy.expiryPollMs) : undefined;
  enrollmentExpiry?.unref();
  const heartbeat = setInterval(() => {
    if (managedEnrollment) {
      const expired = new Set(managedEnrollment.pruneExpired());
      if (expired.size) {
        for (const ws of sockets) {
          if (
            expired.has(ws.data.serverId) &&
            !trustedHostKeys.has(ws.data.serverId)
          ) {
            ws.close(1008, "host enrollment expired");
          }
        }
      }
    }
    for (const ws of sockets) {
      if (Date.now() - ws.data.lastSeen > DEAD_PEER_MS && !(monthlyPacing && ws.data.inboundWait?.paused))
        ws.close(1001, "heartbeat timeout");
      else ws.ping();
    }
  }, PING_INTERVAL_MS);
  heartbeat.unref();
  return {
    server,
    reloadPublicPolicySnapshot,
    enrollManagedHost,
    canNotifyNear(memberId: string): boolean {
      return [...rooms.values()].some(room => room.host?.data.memberId === memberId && room.host.readyState === WebSocket.OPEN);
    },
    notifyClaimedNear(memberId: string, month: string): void {
      trafficMeter?.deliverClaimedNear(memberId, month);
    },
    get port() {
      return server.port;
    },
    publicHostReady(serverId: string): boolean {
      const room = rooms.get(serverId);
      return !!room?.host && !!room.hostPublicKey;
    },
    stats(serverId: string) {
      const room = rooms.get(serverId);
      return room
        ? {
            host: !!room.host,
            clients: room.clients.size,
            publicRequests: room.publicRequests.size,
            publicSlots: room.publicSlots,
            bytes: room.bytes,
            failures: { ...room.failures },
          }
        : {
            host: false,
            clients: 0,
            publicRequests: 0,
            publicSlots: 0,
            bytes: 0,
            failures: {} as Record<string, number>,
          };
    },
    trafficUsage(memberId: string): RelayTrafficUsage | undefined {
      return trafficMeter?.usage(memberId);
    },
    trafficPacingStats() {
      return { waitingBytes: currentWaitingBytes(), peakWaitingBytes, pausedIngressBytes, legacyOutboundBytes, peakLegacyOutboundBytes, peakLegacyOutboundPerMember, retainedPublicBodyBytes };
    },
    stop() {
      browserOtp?.stop();
      if (ledgerRetry) clearInterval(ledgerRetry);
      clearInterval(heartbeat);
      if (enrollmentExpiry) clearInterval(enrollmentExpiry);
      for (const ws of sockets) ws.close(1001, "relay stopping");
      for (const room of rooms.values()) {
        for (const pending of room.publicRequests.values()) {
          clearTimeout(pending.timer);
          pending.releaseSlot();
          pending.resolve(new Response("Relay stopping", { status: 503 }));
        }
        room.publicRequests.clear();
      }
      server.stop(true);
      options.trafficStore?.close?.();
      options.appKillSwitch?.close?.();
      options.publicVisitorWriteLedger?.close();
    },
  };
}
