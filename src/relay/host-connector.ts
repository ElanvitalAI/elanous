import { enrollRelayHost, type HostEnrollmentClientOptions } from './host-enrollment-client.js';
import { RelayFileChunker } from './relay-file-chunker.js';
import { debug } from "../debug/log.js";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  type KeyLike,
} from "node:crypto";
import {
  closeSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
  constants as fsConstants,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { openToOthers } from "../platform/private-mode.js";
import { privateWindowsPolicyParent, windowsPolicyFile } from "../platform/windows-credential-root.js";
import { ownerOnly, writeOwnerOnlyFile, type Protect } from "../kit/compute-grant/owner-only.js";
import { OUTSIDE_LINE_CAPABILITY } from "./outside-line.js";
import { DEVICE_TICKETS_CAPABILITY, writeDeviceTickets, type DeviceTicket } from "./device-tickets.js";
import {
  acceptDaemonChannel,
  challengeMessage,
  deserializeDaemonKeyPair,
  generateDaemonKeyPair,
  serializeDaemonKeyPair,
  serverIdFromPublicKey,
  type DaemonKeyPair,
  type EncryptedChannel,
} from "./channel.js";
import {
  MAX_MUX_FRAME_BYTES,
  MuxDecoder,
  MuxEncoder,
  MuxStreamState,
  type MuxFrame,
} from "./mux.js";
import { elanousConfigDir } from "../nexus/config/paths.js";
import type { AutoPublicAppRegistration } from "./public-app-auto-registration.js";
import { validateRelayUrl } from './relay-url.js';

const CLIENT_ID_BYTES = 4;
const APP_RESPONSE_LIMIT = Math.floor((MAX_MUX_FRAME_BYTES - 1024) * 0.7);
const PACED_FILE_CHUNK_BYTES = 60 * 1024;
const INTERACTIVE_CHUNK_BYTES = 16 * 1024;
/**
 * WEBCHAT-SESSION-HANDOFF — a response envelope's headers. `Object.fromEntries` keeps only the
 * LAST Set-Cookie, so a handler that sets several (the web-chat exchange sets one per path:
 * /app/chat · /v1/prompt/stream · /v1/chat/events) lost all but one across the relay. They go
 * as one comma-joined header, which the relay's public response path splits back apart.
 */
function envelopeHeaders(headers: Headers): Record<string, string> {
  const out = Object.fromEntries(headers.entries());
  const cookies = headers.getSetCookie();
  if (cookies.length > 1) out["set-cookie"] = cookies.join(", ");
  return out;
}
const MAX_PENDING_REQUESTS_PER_CLIENT = 32;
const MAX_PENDING_REQUEST_BYTES_PER_CLIENT = 4 * 1024 * 1024;

export interface RelayHostResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  /** Base64 body keeps binary app responses intact across the mux JSON envelope. */
  readonly body: string;
  /**
   * 출처: #39009 — bare 오리진 회원 채팅 API SSE 스트리밍. true 면 몸통을
   * 통째로 base64 로 싣지 않는다: `body` 는 빈 헤더-only scaffold 이고
   * 실제 바디는 뒤따르는 `{chunk:"<base64>"}` 데이터 프레임으로 흘러간다.
   */
  readonly stream?: boolean;
}

export interface RelayHostConnectorOptions {
  /** An answer that is too large for one frame goes in pieces instead of «too large». Only for a relay that serves one computer alone: on a shared one such
   * an answer would take the line of everybody behind it. */
  readonly largeInPieces?: boolean;
  readonly managedEnrollment?: HostEnrollmentClientOptions;
  readonly relayUrl: string;
  readonly daemonKeys: DaemonKeyPair;
  readonly hostSigningKey: KeyLike;
  readonly handleRequest: (
    request: Request,
  ) => Response | undefined | Promise<Response | undefined>;
  /** Fresh, server-bound relay.connect credential for a member-gated relay. */
  readonly getMemberToken?: (
    serverId: string,
    signal?: AbortSignal,
  ) => string | Promise<string>;
  /**
   * (출처: #39104) 회원 서버 역할 서비스 토큰(ems_) — «아무 회원의 핸들 핀
   * 불리언 읽기» 자격. 회원(emt_) 토큰과 함께 프로토콜 목록에 실린다.
   */
  readonly getMemberServiceToken?: (
    serverId: string,
    signal?: AbortSignal,
  ) => string | Promise<string>;
  readonly webSocketFactory?: (url: string, protocols?: string[]) => WebSocket;
  readonly onError?: (error: Error) => void;
  readonly onClose?: () => void;
  readonly onTrafficState?: (state: { state: "ok" | "near" | "slow"; endsAt: string }) => void;
  /** A small device came in by a ticket this computer named. Its bytes go to the device door, never to `handleRequest`. Absent: such lines are closed. */
  readonly onDeviceLine?: (line: RelayDeviceLine) => RelayDeviceEnd;
  /** A browser on a foreign computer wants the terminals. Its bytes go to that door, never to `handleRequest`. Absent: such lines are closed. */
  readonly onOutsideLine?: (line: RelayOutsideLine) => RelayDeviceEnd;
  readonly signal?: AbortSignal;
  readonly readyTimeoutMs?: number;
}

export interface RelayDeviceLine { send(bytes: Uint8Array): void; close(): void }
/** `handle`: the name in the address, as the relay saw it. `known`: a finger opened it, so it no longer counts as a stranger's. */
export interface RelayOutsideLine { readonly handle: string; send(bytes: Uint8Array): void; close(code?: number): void; known(): void }
export interface RelayDeviceEnd { take(bytes: Uint8Array): void; gone(): void }

export interface RelayHostIdentity {
  readonly daemonKeys: DaemonKeyPair;
  readonly hostSigningKey: KeyLike;
  readonly hostSigningPublicKey: string;
  readonly serverId: string;
}

export interface RelayHostConnection {
  readonly serverId: string;
  readonly readyState: number;
  /** This relay said that it takes tickets for small devices. */
  readonly takesDeviceTickets: boolean;
  /** Names every ticket that is good from now on. False = this relay takes none, and nothing was sent. */
  nameDeviceTickets(tickets: readonly DeviceTicket[]): boolean;
  /** This relay carries lines from outside to the door for terminals. */
  readonly takesOutsideLines: boolean;
  /** Says whether the owner opened that door. False = this relay takes none, and nothing was sent. */
  sayOutsideDoor(on: boolean): boolean;
  registerPublicApp(
    input: Omit<AutoPublicAppRegistration, "serverId">,
  ): Promise<void>;
  unregisterPublicApp(
    input: Pick<
      AutoPublicAppRegistration,
      "user" | "app" | "deploymentId" | "grantId"
    >,
  ): Promise<void>;
  pinPublicHandle(user: string, memberId: string): Promise<void>;
  /** OP #105017 ⓐ① — relay «핀 읽기» 질의. 응답은 «살아 있는 핀» 불리언만이고 거부·실패는 false(fail-closed ②). */
  publicHandlePinQuery(user: string, memberId: string): Promise<boolean>;
  /** WEBCHAT-PIN-RESTORE — relay 정적 claim 중 이 연결 소유 회원 몫 핸들 목록(실패·무응답은 빈 목록 · fail-closed). */
  publicHandleClaimsQuery(): Promise<{ handle: string; memberId: string }[]>;
  close(code?: number, reason?: string): void;
}

interface ClientChannel {
  readonly channel: EncryptedChannel;
  readonly decoder: MuxDecoder;
  readonly encoder: MuxEncoder;
  readonly pendingRequests: Map<number, PendingHttpRequest>;
  readonly activeRequests: Map<number, ActiveHttpRequest>;
  pendingRequestBytes: number;
  activeRequestBytes: number;
}

interface ActiveHttpRequest {
  readonly controller: AbortController;
  readonly byteLength: number;
}

interface PendingHttpRequest {
  readonly open: Extract<MuxFrame, { kind: "open" }> & { protocol: "http" };
  readonly url: URL;
  readonly chunks: Uint8Array[];
  readonly expectedLength?: number;
  byteLength: number;
}

const MAX_REQUEST_BODY_BYTES = MAX_MUX_FRAME_BYTES;

interface SerializedRelayHostIdentity {
  readonly version: 1;
  readonly daemonKeys: ReturnType<typeof serializeDaemonKeyPair>;
  readonly hostSigningPrivateKey: string;
  readonly hostSigningPublicKey: string;
}

function publicKeyB64url(key: KeyLike): string {
  const der = createPublicKey(key).export({
    format: "der",
    type: "spki",
  }) as Buffer;
  return der.subarray(-32).toString("base64url");
}

function descriptorPath(fd: number): string {
  if (process.platform === "linux") return `/proc/self/fd/${fd}`;
  if (process.platform === "darwin") return `/dev/fd/${fd}`;
  throw new Error(
    "relay host identity descriptor paths are unsupported on this platform",
  );
}

/**
 * Windows has neither no-follow opens nor descriptor paths. The folder must be a real one inside this person's own
 * profile (no link or junction on the way), and the file is readable by that person only.
 */
function windowsIdentityPath(file: string): string {
  const path = resolve(file);
  const rel = relative(resolve(elanousConfigDir()), path);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("relay host identity must stay inside the elanous config directory");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!privateWindowsPolicyParent(dirname(path), process.env.USERPROFILE, { platform: "win32" }))
    throw new Error("relay host identity parent directories must not use symlinks");
  return path;
}

export interface IdentityFileOptions { platform?: NodeJS.Platform; protect?: Protect }

/** The whole file appears at once, and never over one that another process made first. */
function createWindowsIdentity(path: string, text: string, protect: Protect): void {
  const made = `${path}.${randomUUID()}.new`;
  writeOwnerOnlyFile(made, text, protect);
  try { linkSync(made, path); } finally { unlinkSync(made); }
}

function openIdentityParent(file: string, platform: NodeJS.Platform): { fd?: number; path: string } {
  if (platform === "win32") return { path: windowsIdentityPath(file) };
  const configuredRoot = resolve(elanousConfigDir());
  const canonicalParent = realpathSync(dirname(configuredRoot));
  const rootName = basename(configuredRoot);
  let root = join(canonicalParent, rootName);
  try {
    if (lstatSync(root).isSymbolicLink())
      throw new Error(
        "relay host identity config directory must not use symlinks",
      );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(root, { mode: 0o700 });
  }
  root = realpathSync(root);
  if (root !== join(canonicalParent, rootName))
    throw new Error(
      "relay host identity config directory must not use symlinks",
    );
  const path = resolve(file);
  const rel = relative(configuredRoot, path);
  if (
    !rel ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith("/")
  ) {
    throw new Error(
      "relay host identity must stay inside the elanous config directory",
    );
  }
  const noFollow = fsConstants.O_NOFOLLOW;
  const directory = fsConstants.O_DIRECTORY;
  if (typeof noFollow !== "number" || typeof directory !== "number")
    throw new Error(
      "relay host identity no-follow directory open is unavailable",
    );
  const rootParts = relative(sep, root).split(sep).filter(Boolean);
  const parentParts = [
    ...rootParts,
    ...dirname(rel).split(sep).filter(Boolean),
  ];
  let fd = openSync(sep, fsConstants.O_RDONLY | directory | noFollow);
  try {
    for (const part of parentParts) {
      // Darwin's /dev/fd/N is readable by open/realpath but mkdir cannot create below it.
      // Resolve the already pinned directory descriptor to its canonical path there;
      // Linux keeps all child operations descriptor-relative through /proc/self/fd.
      const parentPath =
        process.platform === "darwin"
          ? realpathSync(descriptorPath(fd))
          : descriptorPath(fd);
      const child = join(parentPath, part);
      let next: number;
      try {
        next = openSync(child, fsConstants.O_RDONLY | directory | noFollow);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          code === "ELOOP" ||
          (code === "ENOTDIR" && lstatSync(child).isSymbolicLink())
        ) {
          throw new Error(
            "relay host identity parent directories must not use symlinks",
          );
        }
        if (code !== "ENOENT") throw error;
        mkdirSync(child, { mode: 0o700 });
        next = openSync(child, fsConstants.O_RDONLY | directory | noFollow);
      }
      const stat = fstatSync(next);
      if (!stat.isDirectory()) {
        closeSync(next);
        throw new Error("relay host identity parent must be a directory");
      }
      if (process.platform === "darwin") {
        try {
          const canonicalChild = realpathSync(child);
          if (canonicalChild !== child)
            throw new Error(
              "relay host identity parent directories must not use symlinks",
            );
          const named = statSync(child);
          if (named.dev !== stat.dev || named.ino !== stat.ino)
            throw new Error("relay host identity parent changed while opening");
        } catch (error) {
          closeSync(next);
          throw error;
        }
      }
      closeSync(fd);
      fd = next;
    }
    const parentPath =
      process.platform === "darwin"
        ? realpathSync(descriptorPath(fd))
        : descriptorPath(fd);
    return { fd, path: join(parentPath, basename(path)) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function existingIdentity(file: string, platform: NodeJS.Platform): SerializedRelayHostIdentity {
  const windows = platform === "win32";
  const noFollow = windows ? 0 : fsConstants.O_NOFOLLOW;
  if (typeof noFollow !== "number")
    throw new Error("relay host identity no-follow open is unavailable");
  if (windows) windowsPolicyFile(file);
  const fd = openSync(file, fsConstants.O_RDONLY | noFollow);
  let parsed: Partial<SerializedRelayHostIdentity>;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error("relay host identity must be a regular file");
    if (openToOthers(stat.mode, platform))
      throw new Error("relay host identity permissions must be 0600");
    parsed = JSON.parse(
      readFileSync(fd, "utf8"),
    ) as Partial<SerializedRelayHostIdentity>;
  } finally {
    closeSync(fd);
  }
  if (
    parsed.version !== 1 ||
    typeof parsed.hostSigningPrivateKey !== "string" ||
    typeof parsed.hostSigningPublicKey !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(parsed.hostSigningPublicKey) ||
    typeof parsed.daemonKeys?.publicKey !== "string" ||
    typeof parsed.daemonKeys?.secretKey !== "string"
  ) {
    throw new Error("invalid relay host identity file");
  }
  const signingKey = createPrivateKey(parsed.hostSigningPrivateKey);
  if (publicKeyB64url(signingKey) !== parsed.hostSigningPublicKey)
    throw new Error("relay host signing key pair mismatch");
  return parsed as SerializedRelayHostIdentity;
}

/** Load or create a private X25519 daemon key and Ed25519 signing key in a 0600 file. */
export async function loadOrCreateRelayHostIdentity(
  file = join(elanousConfigDir(), "relay", "host-key.json"),
  options: IdentityFileOptions = {},
): Promise<RelayHostIdentity> {
  const platform = options.platform ?? process.platform;
  const location = openIdentityParent(file, platform);
  let serialized: SerializedRelayHostIdentity;
  try {
    try {
      serialized = existingIdentity(location.path, platform);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const daemonKeys = await generateDaemonKeyPair();
      const signingKeys = generateKeyPairSync("ed25519");
      const record: SerializedRelayHostIdentity = {
        version: 1,
        daemonKeys: serializeDaemonKeyPair(daemonKeys),
        hostSigningPrivateKey: String(
          signingKeys.privateKey.export({ format: "pem", type: "pkcs8" }),
        ),
        hostSigningPublicKey: publicKeyB64url(signingKeys.privateKey),
      };
      let fileFd: number | undefined;
      try {
        if (location.fd === undefined) createWindowsIdentity(location.path, `${JSON.stringify(record)}\n`, options.protect ?? ownerOnly(platform));
        else {
          fileFd = openSync(
            location.path,
            fsConstants.O_WRONLY |
              fsConstants.O_CREAT |
              fsConstants.O_EXCL |
              fsConstants.O_NOFOLLOW,
            0o600,
          );
          writeFileSync(fileFd, `${JSON.stringify(record)}\n`, "utf8");
          const written = fstatSync(fileFd);
          if ((written.mode & 0o077) !== 0 || written.nlink !== 1)
            throw new Error("relay host identity was not created privately");
        }
        serialized = record;
      } catch (writeError) {
        if ((writeError as NodeJS.ErrnoException).code !== "EEXIST")
          throw writeError;
        serialized = existingIdentity(location.path, platform);
      } finally {
        if (fileFd !== undefined) closeSync(fileFd);
      }
    }
  } finally {
    if (location.fd !== undefined) closeSync(location.fd);
  }

  const daemon = await deserializeDaemonKeyPair(serialized.daemonKeys);
  if (!daemon.ok)
    throw new Error(`invalid relay daemon identity: ${daemon.reason}`);
  const hostSigningKey = createPrivateKey(serialized.hostSigningPrivateKey);
  return {
    daemonKeys: daemon.value,
    hostSigningKey,
    hostSigningPublicKey: serialized.hostSigningPublicKey,
    serverId: serverIdFromPublicKey(daemon.value.publicKey),
  };
}

export { validateRelayUrl };

/**
 * PHONE-RELAY-PASEO — what a phone needs to reach this host through the relay without a tailnet:
 * the relay's `/client` URL for this server and the daemon's X25519 public key to pin (a relay that
 * swaps keys cannot read traffic: the phone refuses any other key). Same URL validation as the host
 * connection, so a link is never minted for a relay the host itself would refuse.
 */
export interface RelayPairing {
  readonly clientUrl: string;
  readonly serverId: string;
  /** Standard base64 of the 32-byte daemon public key (same encoding as the identity file). */
  readonly daemonPublicKey: string;
}

export function relayPairingFromIdentity(
  identity: Pick<RelayHostIdentity, "daemonKeys" | "serverId">,
  relayUrl: string,
): RelayPairing {
  const url = validateRelayUrl(relayUrl);
  url.pathname = "/client";
  url.search = "";
  url.searchParams.set("serverId", identity.serverId);
  return {
    clientUrl: url.toString(),
    serverId: identity.serverId,
    daemonPublicKey: Buffer.from(identity.daemonKeys.publicKey).toString("base64"),
  };
}

function binaryMessage(data: unknown): Uint8Array | undefined {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return undefined;
}

function clientPrefixed(clientId: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(CLIENT_ID_BYTES + payload.length);
  new DataView(frame.buffer).setUint32(0, clientId, false);
  frame.set(payload, CLIENT_ID_BYTES);
  return frame;
}

function clientPrefix(
  data: Uint8Array,
): { clientId: number; payload: Uint8Array } | undefined {
  if (data.length <= CLIENT_ID_BYTES) return undefined;
  return {
    clientId: new DataView(
      data.buffer,
      data.byteOffset,
      CLIENT_ID_BYTES,
    ).getUint32(0, false),
    payload: data.subarray(CLIENT_ID_BYTES),
  };
}

function httpUrl(frame: Extract<MuxFrame, { kind: "open" }>): URL | undefined {
  if (frame.protocol !== "http") return undefined;
  const host = frame.headers.host;
  if (typeof host !== "string" || !host || /[\s/@\\]/.test(host))
    return undefined;
  try {
    const url = new URL(frame.path, `http://${host}`);
    if (url.origin !== `http://${host}` || url.username || url.password)
      return undefined;
    return url;
  } catch {
    return undefined;
  }
}

function requestFromPending(
  pending: PendingHttpRequest,
  signal: AbortSignal,
): Request | undefined {
  if (
    pending.expectedLength !== undefined &&
    pending.expectedLength !== pending.byteLength
  )
    return undefined;
  const method = pending.open.method.toUpperCase();
  if ((method === "GET" || method === "HEAD") && pending.byteLength > 0)
    return undefined;
  try {
    const headers = new Headers(pending.open.headers);
    headers.delete("x-elanous-pacing-stream");
    const body =
      pending.byteLength > 0
        ? Buffer.concat(pending.chunks.map((chunk) => Buffer.from(chunk)))
        : undefined;
    return new Request(pending.url, {
      method,
      headers,
      signal,
      ...(body ? { body } : {}),
    });
  } catch {
    return undefined;
  }
}

/** Read an existing single-frame response without buffering an arbitrarily large body.
 * The size limit and 413 behavior remain unchanged for non-streamed responses. */
export async function readBoundedRelayResponse(response: Response, limit: number): Promise<Uint8Array | undefined> {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("invalid response limit");
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > limit - total) {
        // Do not wait for an upstream cancel implementation to complete before
        // returning the existing 413 response.
        void reader.cancel("relay response exceeds frame limit").catch(() => {});
        return undefined;
      }
      total += part.value.byteLength;
      parts.push(Uint8Array.from(part.value));
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { body.set(part, offset); offset += part.byteLength; }
    return body;
  } finally {
    reader.releaseLock();
  }
}

async function responseEnvelope(
  response: Response | undefined,
  // 출처: #39009 — SSE/스트리밍 응답이면 헤더-only scaffold envelope 을 만든다.
  stream?: boolean,
): Promise<RelayHostResponse> {
  if (!response)
    return {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: Buffer.from("Not Found").toString("base64"),
    };
  if (stream) {
    // 출처: #39009 — text/event-stream 같은 무한 바디를 여기서 미리 읽으면
    // arrayBuffer() 가 EOF 을 영원히 기다려 교착한다. status/headers 만 실은
    // 헤더-only `stream:true` envelope 을 띄우고 실제 바디는 sendResponse 의
    // `{chunk:"<base64>"}` 프레임으로 뒤따르게 한다.
    return {
      status: response.status,
      headers: envelopeHeaders(response.headers),
      body: "",
      stream: true,
    };
  }
  const body = await readBoundedRelayResponse(response, APP_RESPONSE_LIMIT);
  if (!body) {
    return {
      status: 413,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: Buffer.from("Response too large").toString("base64"),
    };
  }
  return {
    status: response.status,
    headers: envelopeHeaders(response.headers),
    body: Buffer.from(body).toString("base64"),
  };
}

/**
 * Register this daemon as an outbound authenticated host and serve encrypted HTTP mux requests
 * through the supplied local request boundary. Public TLS termination and plain HTTP relay mode
 * are intentionally owned by the later relay-public-mode card.
 */
export async function connectRelayHost(
  options: RelayHostConnectorOptions,
): Promise<RelayHostConnection> {
  if (options.signal?.aborted)
    throw new Error("relay host connection aborted before start");
  const relayUrl = validateRelayUrl(options.relayUrl);
  const serverId = serverIdFromPublicKey(options.daemonKeys.publicKey);
  const requestedServerId = relayUrl.searchParams.get("serverId");
  if (requestedServerId && requestedServerId !== serverId)
    throw new Error("relayUrl serverId does not match daemon public key");
  relayUrl.searchParams.set("serverId", serverId);
  const memberToken = await options.getMemberToken?.(serverId, options.signal);
  // A refused or unreachable enrollment must not stop a computer the relay already trusts by its written key.
  // The relay decides: it turns away a computer that has neither, and the usual retry enrolls again.
  let enrollmentLease: Awaited<ReturnType<typeof enrollRelayHost>> | undefined;
  if (options.managedEnrollment) {
    try { enrollmentLease = await enrollRelayHost({ config: options.managedEnrollment, relayUrl, serverId, signingKey: options.hostSigningKey, signal: options.signal }); }
    catch (error) {
      if (options.signal?.aborted) throw error;
      options.onError?.(error instanceof Error ? error : new Error("relay enrollment failed"));
    }
  }
  // (출처: #39104) 회원 서버 역할 서비스 토큰(ems_) — 타 회원 홈 «핀 읽기» 자격.
  const memberServiceToken = await options.getMemberServiceToken?.(
    serverId,
    options.signal,
  );
  if (options.signal?.aborted)
    throw new Error("relay host connection aborted before socket");
  if (memberToken !== undefined && !/^emt_[A-Za-z0-9_-]+$/.test(memberToken)) {
    throw new Error("invalid relay member token");
  }
  if (
    memberServiceToken !== undefined &&
    !/^ems_[A-Za-z0-9_-]+$/.test(memberServiceToken) // (출처: #39104)
  ) {
    throw new Error("invalid relay member service token");
  }
  // (출처: #106092) ⓑ — 순수 서비스 연결(ems_ 만)은 room.services 슬롯 전용:
  // relay 가 서비스 연결의 host-public-key 를 회신 없이 무시하므로
  // publicKeyAccepted 대기(5초)는 영원히 만료된다. #106129 ① — 이 대기가
  // 질의 race(2초)보다 길어 «public-handle-pin-query» 가 조용히 미전송되던
  // 미도달(RED 39112-32a041add8e 시험⑤ · 2004ms)을 수리한다.
  const serviceOnly = memberServiceToken !== undefined && !memberToken;
  const socket = (
    options.webSocketFactory ??
    ((url, protocols) => new WebSocket(url, protocols))
  )(
    relayUrl.toString(),
    // (출처: #39104) 두 자격을 모두 프로토콜 목록에 실는다(emt_ 회원 + ems_ 서비스).
    memberToken
      ? [memberToken, ...(memberServiceToken ? [memberServiceToken] : [])]
      : memberServiceToken
        ? [memberServiceToken]
        : undefined,
  );
  const clients = new Map<number, ClientChannel>();
  const clientQueues = new Map<number, Promise<void>>();
  const pendingCredits = new Map<string, { resolve: (status: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const deviceLines = new Map<number, RelayDeviceEnd>();
  let takesDeviceTickets = false;
  let takesOutsideLines = false;
  let hostFrameCredit = false;
  let monthlyPacing = false;
  let nextFrameSendAt = 0;
  let closed = false;
  let authenticated = false;
  // (출처: #106092) ⓑ — 순수 서비스 연결은 host-public-key 승인을 기다리지 않는다.
  let publicKeyAccepted = serviceOnly;
  const publicKeyWaiters = new Set<{
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const pendingAppControls = new Map<
    string,
    {
      resolve: (value?: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const failPendingControls = () => {
    for (const pending of pendingCredits.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("relay credit connection closed"));
    }
    pendingCredits.clear();
    for (const pending of publicKeyWaiters) {
      clearTimeout(pending.timer);
      pending.reject(new Error("relay public host key connection closed"));
    }
    publicKeyWaiters.clear();
    for (const pending of pendingAppControls.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("relay app registration connection closed"));
    }
    pendingAppControls.clear();
  };
  const sendAppControl = async (
    type:
      | "public-app-register"
      | "public-app-unregister"
      | "public-handle-pin"
      | "public-handle-pin-query"
      | "public-handle-claims-query",
    registration: object,
  ): Promise<unknown> => {
    if (closed || !authenticated || socket.readyState !== WebSocket.OPEN)
      throw new Error("relay app registration is unavailable");
    // (출처: #39121 · OP #106339 재측정) emt_+ems_ 혼합 연결은 serviceOnly 아님 —
    // 핀 질의 프레임만 승인 대기 제외(옛 345e91c634f8 논리를 #39116 serviceOnly
    // 스킵과 공존해 재적용). emt_+ems_ 를 모두 실은 연결(#39104 설계)은
    // publicKeyAccepted=false 로 시작하고 relay 는 서비스 자격 연결의
    // host-public-key 회신을 무시하므로, 이 대기(5초)가 질의 race(2초)보다
    // 길어 프레임이 조용히 미전송되었다. 그 프레임만 즉시 발송 · 다른
    // app-control 프레임은 기존 대기 유지. 발송 뒤 회답 지연·무회답은
    // publicHandlePinQuery 의 2초 상한(OP #105876)이 덮는다.
    if (!publicKeyAccepted && type !== "public-handle-pin-query" && type !== "public-handle-claims-query")
      await new Promise<void>((resolve, reject) => {
        const pending = {
          resolve,
          reject,
          timer: setTimeout(() => {
            publicKeyWaiters.delete(pending);
            reject(
              new Error("relay public host key acknowledgement timed out"),
            );
          }, 5_000),
        };
        publicKeyWaiters.add(pending);
      });
    if (closed || socket.readyState !== WebSocket.OPEN)
      throw new Error("relay app registration connection closed");
    const requestId = randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingAppControls.delete(requestId);
        reject(new Error("relay app registration timed out"));
      }, 5_000);
      pendingAppControls.set(requestId, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ type, requestId, registration }));
      } catch (error) {
        clearTimeout(timer);
        pendingAppControls.delete(requestId);
        reject(
          error instanceof Error
            ? error
            : new Error("relay app registration send failed"),
        );
      }
    });
  };
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const readyTimer = setTimeout(
    () => rejectReady(new Error("relay host authentication timed out")),
    options.readyTimeoutMs ?? 10_000,
  );
  const reportError = (error: unknown) => {
    const normalized =
      error instanceof Error ? error : new Error(String(error));
    options.onError?.(normalized);
    if (!authenticated) rejectReady(normalized);
  };
  const abortConnection = () => {
    rejectReady(new Error("relay host connection aborted"));
    const closeWhenOpen = () => {
      if (socket.readyState === WebSocket.OPEN)
        socket.close(1000, "host connector aborted");
    };
    if (socket.readyState === WebSocket.CONNECTING)
      socket.addEventListener("open", closeWhenOpen, { once: true });
    else closeWhenOpen();
  };
  options.signal?.addEventListener("abort", abortConnection, { once: true });
  if (options.signal?.aborted) abortConnection();

  // Queue plaintext, not sealed frames. Each stream contributes at most one
  // job because its producer awaits completion. This lets text overtake a file
  // waiting for credit without changing any sealed-channel sequence number.
  type FrameJob = {
    clientId: number; state: ClientChannel; plaintext: Uint8Array; signal?: AbortSignal;
    trafficClass: "text" | "bulk"; notBefore: number; creditRequestId?: string;
    resolve: () => void; reject: (error: Error) => void;
  };
  const frameJobs: FrameJob[] = [];
  let framePumpRunning = false;
  const frameIsLive = (job: FrameJob) => clients.get(job.clientId) === job.state && !job.signal?.aborted && socket.readyState === WebSocket.OPEN;
  const requestFrameCredit = (job: FrameJob): Promise<string> => {
    const requestId = randomUUID();
    job.creditRequestId = requestId;
    return new Promise<string>((resolve, reject) => {
      // A lost credit response must not leave this job pending forever.
      const timer = setTimeout(() => { pendingCredits.delete(requestId); reject(new Error("relay traffic credit response timed out")); }, 10_000);
      pendingCredits.set(requestId, { resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ type: "host-frame-credit", clientId: job.clientId,
          bytes: job.plaintext.byteLength + 24, requestId, trafficClass: job.trafficClass }));
      } catch (error) {
        clearTimeout(timer); pendingCredits.delete(requestId); reject(error);
      }
    });
  };
  const pumpFrames = async () => {
    if (framePumpRunning) return;
    framePumpRunning = true;
    try {
      while (frameJobs.length) {
        const now = Date.now();
        for (let i = frameJobs.length - 1; i >= 0; i--) {
          const job = frameJobs[i]!;
          if (!frameIsLive(job)) { frameJobs.splice(i, 1); job.resolve(); }
        }
        if (!frameJobs.length) break;
        if (now < nextFrameSendAt) {
          // Let the relay's connection guard replenish before sending another frame.
          await new Promise<void>(resolve => setTimeout(resolve, Math.min(25, nextFrameSendAt - now)));
          continue;
        }
        let index = frameJobs.findIndex(job => job.notBefore <= now && job.trafficClass === "text");
        if (index < 0) index = frameJobs.findIndex(job => job.notBefore <= now);
        // Every remaining job is waiting for its next credit attempt.
        if (index < 0) { await new Promise<void>(resolve => setTimeout(resolve, 25)); continue; }
        const job = frameJobs.splice(index, 1)[0]!;
        try {
          const status = await requestFrameCredit(job);
          if (!frameIsLive(job)) {
            if (status === "granted" && socket.readyState === WebSocket.OPEN)
              socket.send(JSON.stringify({ type: "host-frame-credit-cancel", clientId: job.clientId, requestId: job.creditRequestId }));
            job.resolve(); continue;
          }
          if (status === "wait") { job.notBefore = Date.now() + 250; frameJobs.push(job); continue; }
          if (status !== "granted") throw new Error("relay traffic credit unavailable");
          const sealed = job.state.channel.seal(job.plaintext);
          if (!sealed.ok) throw new Error(`relay response encryption failed: ${sealed.reason}`);
          socket.send(clientPrefixed(job.clientId, sealed.value));
          // Keep below the relay's unchanged 1 MiB/s connection guard.
          nextFrameSendAt = Date.now() + Math.ceil((sealed.value.byteLength + 4) * 1000 / (960 * 1024));
          job.resolve();
        } catch (error) { job.reject(error instanceof Error ? error : new Error(String(error))); }
      }
    } finally {
      framePumpRunning = false;
      if (frameJobs.length) void pumpFrames();
    }
  };
  const sendEncrypted = async (clientId: number, state: ClientChannel, plaintext: Uint8Array, signal?: AbortSignal, trafficClass: "text" | "bulk" = "bulk") => {
    if (!hostFrameCredit) {
      if (clients.get(clientId) !== state || signal?.aborted || socket.readyState !== WebSocket.OPEN) return;
      const sealed = state.channel.seal(plaintext);
      if (!sealed.ok) throw new Error(`relay response encryption failed: ${sealed.reason}`);
      socket.send(clientPrefixed(clientId, sealed.value));
      return;
    }
    await new Promise<void>((resolve, reject) => {
      frameJobs.push({ clientId, state, plaintext, signal, trafficClass, notBefore: 0, resolve, reject });
      void pumpFrames();
    });
  };

  const sendResponse = async (
    clientId: number,
    state: ClientChannel,
    streamId: number,
    response: Response | undefined,
    // 출처: #39009 — 스트리밍 중 앱 요청 중단(소비자 연결 해제)을 감지한다.
    signal?: AbortSignal,
    rawStream = false,
  ) => {
    if (clients.get(clientId) !== state) return;
    // 출처: #39009 — SSE(text/event-stream) 응답은 바디가 무한해 단일
    // envelope 에 못 담는다. (a) 헤더-only `stream:true` envelope 데이터
    // 프레임 → (b) `response.body.getReader()` 청크마다 `{chunk:"<base64>"}`
    // 데이터 프레임 → (c) 기존 close 프레임 순으로 흘려보낸다. encode/seal/send
    // 패턴은 아래 비스트리밍 경로를 그대로 복제했다.
    const isEventStream = (
      response?.headers.get("content-type") ?? ""
    )
      .toLowerCase()
      .startsWith("text/event-stream");
    const isTextResponse = /^(text\/|application\/json(?:;|$))/i.test(response?.headers.get("content-type") ?? "");
    let inPieces = false;
    if (options.largeInPieces && response?.body && !isEventStream && !rawStream) {
      const whole = new Uint8Array(await response.arrayBuffer());
      inPieces = whole.byteLength > APP_RESPONSE_LIMIT;
      response = new Response(whole, { status: response.status, headers: response.headers });
    }
    if (response && (isEventStream || inPieces || (rawStream && response.body && ![204, 205, 304].includes(response.status)))) {
      const streamEnvelope = await responseEnvelope(response, true);
      const envelopeFrame = state.encoder.encode({
        streamId,
        kind: "data",
        data: new TextEncoder().encode(JSON.stringify(streamEnvelope)),
      });
      if (!envelopeFrame.ok)
        throw new Error(
          `relay response mux encode failed: ${envelopeFrame.reason}`,
        );
      await sendEncrypted(clientId, state, envelopeFrame.value, signal, "text");
      const reader = response.body?.getReader();
      if (reader) {
        let complete = false;
        const cancelReader = () => { void reader.cancel().catch(() => {}); };
        signal?.addEventListener("abort", cancelReader, { once: true });
        const sendPiece = async (piece: Uint8Array) => {
          if (clients.get(clientId) !== state || signal?.aborted) throw new Error("relay stream cancelled");
          let data: Uint8Array;
          if (rawStream) {
            data = new Uint8Array(piece.byteLength + 1);
            data.set(piece, 1);
          } else data = new TextEncoder().encode(JSON.stringify({ chunk: Buffer.from(piece).toString("base64") }));
          const chunkFrame = state.encoder.encode({ streamId, kind: "data", data });
          if (!chunkFrame.ok) throw new Error(`relay response mux encode failed: ${chunkFrame.reason}`);
          await sendEncrypted(clientId, state, chunkFrame.value, signal, isEventStream || isTextResponse ? "text" : "bulk");
        };
        // Coalesce only binary file data. Interactive text is emitted immediately.
        const chunker = rawStream && !isEventStream && !isTextResponse ? new RelayFileChunker(monthlyPacing ? 4 * 1024 : PACED_FILE_CHUNK_BYTES) : undefined;
        try {
          if (signal?.aborted) return;
          for (;;) {
            const part = await reader.read();
            if (clients.get(clientId) !== state || signal?.aborted) return;
            if (part.done) break;
            if (chunker) await chunker.write(part.value, sendPiece);
            else for (let offset = 0; offset < part.value.byteLength; offset += INTERACTIVE_CHUNK_BYTES) {
              await sendPiece(part.value.subarray(offset, offset + INTERACTIVE_CHUNK_BYTES));
            }
            if (clients.get(clientId) !== state || signal?.aborted) return;
          }
          if (chunker) await chunker.finish(sendPiece);
          if (clients.get(clientId) !== state || signal?.aborted) return;
          complete = true;
        } finally {
          signal?.removeEventListener("abort", cancelReader);
          if (!complete) cancelReader();
          reader.releaseLock();
        }
      }
      const closeFrame = state.encoder.encode({
        streamId,
        kind: "close",
        reason: "",
      });
      if (!closeFrame.ok)
        throw new Error(`relay response mux close failed: ${closeFrame.reason}`);
      await sendEncrypted(clientId, state, closeFrame.value, signal, "text");
      return;
    }
    const envelope = await responseEnvelope(response);
    const data = state.encoder.encode({
      streamId,
      kind: "data",
      data: new TextEncoder().encode(JSON.stringify(envelope)),
    });
    if (!data.ok)
      throw new Error(`relay response mux encode failed: ${data.reason}`);
    await sendEncrypted(clientId, state, data.value, signal, data.value.byteLength <= 8 * 1024 ? "text" : "bulk");
    const close = state.encoder.encode({ streamId, kind: "close", reason: "" });
    if (!close.ok)
      throw new Error(`relay response mux close failed: ${close.reason}`);
    await sendEncrypted(clientId, state, close.value, signal, "text");
  };

  const dispatchRequest = (
    clientId: number,
    state: ClientChannel,
    streamId: number,
    pending: PendingHttpRequest,
    active: ActiveHttpRequest,
  ) => {
    const request = requestFromPending(pending, active.controller.signal);
    if (!request) {
      state.activeRequests.delete(streamId);
      state.activeRequestBytes -= active.byteLength;
      void sendResponse(
        clientId,
        state,
        streamId,
        new Response("Invalid HTTP request body", { status: 400 }),
      ).catch(reportError);
      return;
    }
    void (async () => {
      let response: Response | undefined;
      try {
        response = await options.handleRequest(request);
      } catch (error) {
        if (!active.controller.signal.aborted) reportError(error);
        response = new Response("Host request failed", { status: 502 });
      }
      if (!active.controller.signal.aborted)
        await sendResponse(
          clientId,
          state,
          streamId,
          response,
          active.controller.signal,
          hostFrameCredit && pending.open.headers["x-elanous-pacing-stream"] === "1",
        );
    })()
      .catch((error) => {
        if (!active.controller.signal.aborted) reportError(error);
      })
      .finally(() => {
        if (state.activeRequests.get(streamId) === active) {
          state.activeRequests.delete(streamId);
          state.activeRequestBytes = Math.max(
            0,
            state.activeRequestBytes - active.byteLength,
          );
        }
      });
  };

  const processBinary = async (clientId: number, payload: Uint8Array) => {
    let current = clients.get(clientId);
    if (!current) {
      if (payload.length !== 32)
        throw new Error(`relay client ${clientId} sent an invalid channel key`);
      const accepted = await acceptDaemonChannel(options.daemonKeys, payload);
      if (!accepted.ok)
        throw new Error(
          `relay client ${clientId} channel rejected: ${accepted.reason}`,
        );
      const streams = new MuxStreamState();
      clients.set(clientId, {
        channel: accepted.value,
        decoder: new MuxDecoder(streams),
        encoder: new MuxEncoder(streams),
        pendingRequests: new Map(),
        activeRequests: new Map(),
        pendingRequestBytes: 0,
        activeRequestBytes: 0,
      });
      return;
    }

    const opened = current.channel.open(payload);
    if (!opened.ok)
      throw new Error(
        `relay client ${clientId} frame rejected: ${opened.reason}`,
      );
    const decoded = current.decoder.decode(opened.value);
    if (!decoded.ok)
      throw new Error(
        `relay client ${clientId} mux rejected: ${decoded.reason}`,
      );
    const frame = decoded.value;
    if (frame.kind === "open") {
      const url = httpUrl(frame);
      const streamId = frame.streamId;
      if (!url || frame.protocol !== "http") {
        await sendResponse(
          clientId,
          current,
          streamId,
          new Response("Unsupported relay request", { status: 400 }),
        );
        return;
      }
      if (current.activeRequests.has(streamId)) {
        await sendResponse(
          clientId,
          current,
          streamId,
          new Response("Request stream is still cancelling", { status: 429 }),
        );
        return;
      }
      if (
        current.pendingRequests.size + current.activeRequests.size >=
        MAX_PENDING_REQUESTS_PER_CLIENT
      ) {
        await sendResponse(
          clientId,
          current,
          streamId,
          new Response("Too many pending requests", { status: 429 }),
        );
        return;
      }
      const lengthEntry = Object.entries(frame.headers).find(
        ([name]) => name.toLowerCase() === "content-length",
      );
      const lengthHeader = lengthEntry?.[1];
      if (lengthHeader !== undefined && !/^\d+$/.test(lengthHeader)) {
        await sendResponse(
          clientId,
          current,
          streamId,
          new Response("Invalid Content-Length", { status: 400 }),
        );
        return;
      }
      const expectedLength =
        lengthHeader === undefined ? undefined : Number(lengthHeader);
      if (
        expectedLength !== undefined &&
        (!Number.isSafeInteger(expectedLength) ||
          expectedLength > MAX_REQUEST_BODY_BYTES)
      ) {
        await sendResponse(
          clientId,
          current,
          streamId,
          new Response("Request body too large", { status: 413 }),
        );
        return;
      }
      current.pendingRequests.set(streamId, {
        open: frame,
        url,
        chunks: [],
        ...(expectedLength !== undefined ? { expectedLength } : {}),
        byteLength: 0,
      });
      return;
    }

    if (frame.kind === "data") {
      const pending = current.pendingRequests.get(frame.streamId);
      if (!pending)
        throw new Error(
          `relay client ${clientId} sent body data before HTTP open`,
        );
      const nextLength = pending.byteLength + frame.data.byteLength;
      const pendingBytesExceeded =
        current.pendingRequestBytes +
          current.activeRequestBytes +
          frame.data.byteLength >
        MAX_PENDING_REQUEST_BYTES_PER_CLIENT;
      if (
        nextLength > MAX_REQUEST_BODY_BYTES ||
        (pending.expectedLength !== undefined &&
          nextLength > pending.expectedLength) ||
        pendingBytesExceeded
      ) {
        current.pendingRequests.delete(frame.streamId);
        current.pendingRequestBytes -= pending.byteLength;
        const status = pendingBytesExceeded ? 429 : 413;
        await sendResponse(
          clientId,
          current,
          frame.streamId,
          new Response(
            status === 429
              ? "Pending request memory limit reached"
              : "Request body too large",
            { status },
          ),
        );
        return;
      }
      pending.byteLength = nextLength;
      current.pendingRequestBytes += frame.data.byteLength;
      pending.chunks.push(new Uint8Array(frame.data));
      return;
    }

    if (frame.kind === "close") {
      const pending = current.pendingRequests.get(frame.streamId);
      if (pending) {
        current.pendingRequests.delete(frame.streamId);
        current.pendingRequestBytes -= pending.byteLength;
        return;
      }
      current.activeRequests
        .get(frame.streamId)
        ?.controller.abort(new Error("relay request cancelled by peer"));
      return;
    }

    if (frame.kind === "end") {
      const pending = current.pendingRequests.get(frame.streamId);
      if (!pending) return;
      current.pendingRequests.delete(frame.streamId);
      current.pendingRequestBytes -= pending.byteLength;
      const active: ActiveHttpRequest = {
        controller: new AbortController(),
        byteLength: pending.byteLength,
      };
      current.activeRequests.set(frame.streamId, active);
      current.activeRequestBytes += pending.byteLength;
      dispatchRequest(clientId, current, frame.streamId, pending, active);
    }
  };

  const onControl = (raw: string) => {
    if (options.signal?.aborted) return;
    let control: {
      type?: unknown;
      nonce?: unknown;
      clientId?: unknown;
      capabilities?: unknown;
      requestId?: unknown;
      result?: unknown;
      state?: unknown;
      endsAt?: unknown;
    };
    try {
      control = JSON.parse(raw) as typeof control;
    } catch {
      throw new Error("invalid relay control message");
    }
    if (authenticated && control.type === "relay-traffic-state" &&
        (control.state === "ok" || control.state === "near" || control.state === "slow") &&
        typeof control.endsAt === "string" && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(control.endsAt)) {
      options.onTrafficState?.({ state: control.state, endsAt: control.endsAt });
      return;
    }
    if (
      !authenticated &&
      control.type === "challenge" &&
      typeof control.nonce === "string" &&
      control.nonce
    ) {
      const signature = sign(
        null,
        challengeMessage(serverId, control.nonce),
        options.hostSigningKey,
      );
      socket.send(
        JSON.stringify({
          type: "auth",
          publicKey: publicKeyB64url(options.hostSigningKey),
          signature: Buffer.from(signature).toString("base64url"),
        }),
      );
      return;
    }
    if (control.type === "authenticated") {
      authenticated = true;
      hostFrameCredit = Array.isArray(control.capabilities) && control.capabilities.includes("host-frame-credit-v1");
      takesDeviceTickets = Array.isArray(control.capabilities) && control.capabilities.includes(DEVICE_TICKETS_CAPABILITY);
      takesOutsideLines = Array.isArray(control.capabilities) && control.capabilities.includes(OUTSIDE_LINE_CAPABILITY);
      monthlyPacing = Array.isArray(control.capabilities) && control.capabilities.includes("monthly-pacing-v1");
      clearTimeout(readyTimer);
      if (
        !serviceOnly && // (출처: #106092) ⓑ — 서비스 연결은 room.host 슬롯이 없다: 미전송.
        Array.isArray(control.capabilities) &&
        control.capabilities.includes("public-http-v1")
      ) {
        socket.send(
          JSON.stringify({
            type: "host-public-key",
            publicKey: Buffer.from(options.daemonKeys.publicKey).toString(
              "base64url",
            ),
          }),
        );
      }
      resolveReady();
    }
    if (control.type === "host-frame-credit-result" && typeof control.requestId === "string") {
      const pending = pendingCredits.get(control.requestId);
      if (pending) {
        pendingCredits.delete(control.requestId);
        clearTimeout(pending.timer);
        const status = (control as { status?: unknown }).status;
        pending.resolve(typeof status === "string" ? status : "unavailable");
      }
    }
    if (control.type === "host-public-key-accepted") {
      publicKeyAccepted = true;
      for (const pending of publicKeyWaiters) {
        clearTimeout(pending.timer);
        pending.resolve();
      }
      publicKeyWaiters.clear();
    }
    if (
      (control.type === "public-app-accepted" ||
        control.type === "public-app-rejected") &&
      typeof control.requestId === "string"
    ) {
      const pending = pendingAppControls.get(control.requestId);
      if (pending) {
        pendingAppControls.delete(control.requestId);
        clearTimeout(pending.timer);
        if (control.type === "public-app-accepted")
          pending.resolve(control.result);
        else pending.reject(new Error("relay app registration rejected"));
      }
    }
    if (authenticated && control.type === "client-connected" && (control as { device?: unknown }).device === true && Number.isInteger(control.clientId)) {
      const id = control.clientId as number;
      const close = () => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "device-line-close", clientId: id })); };
      if (!options.onDeviceLine) { deviceLines.set(id, { take() {}, gone() {} }); close(); return; }
      deviceLines.set(id, options.onDeviceLine({
        send: (bytes) => { if (deviceLines.has(id) && socket.readyState === WebSocket.OPEN) socket.send(clientPrefixed(id, bytes)); },
        close,
      }));
      return;
    }
    const outside = (control as { outside?: unknown }).outside;
    if (authenticated && control.type === "client-connected" && typeof outside === "string" && Number.isInteger(control.clientId)) {
      const id = control.clientId as number;
      const say = (value: object) => { if (deviceLines.has(id) && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...value, clientId: id })); };
      deviceLines.set(id, { take() {}, gone() {} });
      const line: RelayOutsideLine = { handle: outside, close: (code = 1000) => say({ type: "outside-line-close", code }), known: () => say({ type: "outside-line-known" }),
        send: (bytes) => { if (deviceLines.has(id) && socket.readyState === WebSocket.OPEN) socket.send(clientPrefixed(id, bytes)); } };
      if (!options.onOutsideLine) { line.close(); return; }
      deviceLines.set(id, options.onOutsideLine(line));
      return;
    }
    if (control.type === "client-disconnected" && deviceLines.has(control.clientId as number)) {
      const line = deviceLines.get(control.clientId as number)!;
      deviceLines.delete(control.clientId as number);
      line.gone();
      return;
    }
    if (
      control.type === "client-disconnected" &&
      Number.isInteger(control.clientId)
    ) {
      const client = clients.get(control.clientId as number);
      if (client) {
        for (const active of client.activeRequests.values())
          active.controller.abort(new Error("relay client disconnected"));
        client.pendingRequests.clear();
        client.pendingRequestBytes = 0;
      }
      clients.delete(control.clientId as number);
      clientQueues.delete(control.clientId as number);
    }
  };

  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      try {
        onControl(event.data);
      } catch (error) {
        reportError(error);
      }
      return;
    }
    const bytes = binaryMessage(event.data);
    const prefixed = bytes && clientPrefix(bytes);
    if (!prefixed) return;
    const deviceLine = deviceLines.get(prefixed.clientId);
    if (deviceLine) {
      try { deviceLine.take(prefixed.payload); } catch (error) { reportError(error); }
      return;
    }
    const previous = clientQueues.get(prefixed.clientId) ?? Promise.resolve();
    const next = previous
      .then(() => processBinary(prefixed.clientId, prefixed.payload))
      .catch(reportError);
    clientQueues.set(prefixed.clientId, next);
    void next.then(() => {
      if (clientQueues.get(prefixed.clientId) === next)
        clientQueues.delete(prefixed.clientId);
    });
  });
  socket.addEventListener("error", () => {
    if (authenticated)
      options.onError?.(new Error("relay host WebSocket error"));
  });
  socket.addEventListener("close", (event) => {
    enrollmentLease?.stop();
    closed = true;
    failPendingControls();
    clearTimeout(readyTimer);
    options.signal?.removeEventListener("abort", abortConnection);
    for (const client of clients.values()) {
      for (const active of client.activeRequests.values())
        active.controller.abort(new Error("relay host connection closed"));
      client.pendingRequests.clear();
      client.pendingRequestBytes = 0;
    }
    clients.clear();
    clientQueues.clear();
    for (const line of deviceLines.values()) line.gone();
    deviceLines.clear();
    if (!authenticated)
      rejectReady(
        new Error(
          `relay host connection closed before authentication (${event.code}: ${event.reason || "no reason"})`,
        ),
      );
    else options.onClose?.();
  });

  try {
    await ready;
    enrollmentLease?.start(() => socket.close(1008, "host enrollment expired"));
  } catch (error) {
    clearTimeout(readyTimer);
    options.signal?.removeEventListener("abort", abortConnection);
    try {
      socket.close();
    } catch {
      /* already closed or connecting */
    }
    throw error;
  }

  return {
    serverId,
    get takesDeviceTickets() { return takesDeviceTickets; },
    get takesOutsideLines() { return takesOutsideLines; },
    sayOutsideDoor(on) {
      if (!takesOutsideLines || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "outside-door", on }));
      return true;
    },
    get readyState() {
      return socket.readyState;
    },
    nameDeviceTickets(tickets) {
      if (!takesDeviceTickets || socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "device-tickets", tickets: writeDeviceTickets(tickets) }));
      return true;
    },
    registerPublicApp(input) {
      return sendAppControl("public-app-register", { ...input, serverId }).then(() => undefined);
    },
    unregisterPublicApp(input) {
      return sendAppControl("public-app-unregister", input).then(() => undefined);
    },
    async pinPublicHandle(user: string, memberId: string) {
      const token = await options.getMemberToken?.(serverId, options.signal);
      if (token !== undefined && !/^emt_[A-Za-z0-9_-]+$/.test(token)) throw new Error("invalid relay member token");
      await sendAppControl("public-handle-pin", { user, memberId, ...(token ? { token } : {}) });
    },
    publicHandlePinQuery(user: string, memberId: string) {
      // (출처: #39104 FU #105876) 회답 2초 상한 — relay 무응답 false, 늦은 회답은 무시.
      const reply = sendAppControl("public-handle-pin-query", { user, memberId }).then(
        (result) => result === true, // OP #105017 ① — 불리언만
        () => false, // OP #105017 ② — 거부·실패는 false(fail-closed)
      );
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 2_000); // OP #105876 — 상한 2s
        reply.then((pinned) => {
          clearTimeout(timer); // 회답 도착 — 타이머 참조 버림(멈춘 프라미스 누적 0)
          resolve(pinned); // 타임아웃 뒤 늦은 회답은 이미 resolve 된 outer 로 no-op 무시
        });
      });
    },
    publicHandleClaimsQuery() {
      type Claim = { handle: string; memberId: string };
      const reply = Promise.resolve().then(() => options.getMemberToken?.(serverId, options.signal))
        .then(token => sendAppControl("public-handle-claims-query", token ? { token } : {})).then(
        (result) =>
          Array.isArray(result)
            ? result.filter(
                (c): c is Claim =>
                  !!c && typeof c.handle === "string" && typeof c.memberId === "string",
              )
            : [],
        (error: unknown) => {
          // 값 없는 사유 코드: 인증 전/끊김 · 회답 타임아웃 · relay 거부 구분.
          const message = error instanceof Error ? error.message : "";
          const reason = message.includes("unavailable") || message.includes("connection closed")
            ? "not-authenticated"
            : message.includes("timed out")
              ? "timeout"
              : "rejected";
          debug.log("relay.host-connector", "claims-query-failed", { reason });
          return [] as Claim[]; // 거부·실패 → 재생 원천 없음(fail-closed)
        },
      );
      return new Promise<Claim[]>((resolve) => {
        const timer = setTimeout(() => {
          debug.log("relay.host-connector", "claims-query-failed", { reason: "timeout" });
          resolve([]);
        }, 2_000); // 핀 질의와 같은 2s 상한
        reply.then((claims) => {
          clearTimeout(timer);
          resolve(claims);
        });
      });
    },
    close(code = 1000, reason = "host connector stopped") {
      enrollmentLease?.stop();
      if (closed) return;
      closed = true;
      failPendingControls();
      clearTimeout(readyTimer);
      options.signal?.removeEventListener("abort", abortConnection);
      for (const client of clients.values()) {
        for (const active of client.activeRequests.values())
          active.controller.abort(new Error("relay host connector stopped"));
        client.pendingRequests.clear();
        client.pendingRequestBytes = 0;
      }
      clients.clear();
      clientQueues.clear();
      socket.close(code, reason);
    },
  };
}
