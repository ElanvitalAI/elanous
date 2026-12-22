import { RECIPE_BUCKET_PATH, recipeBucketRequest } from './recipe-buckets.js';
import { createEnterpriseBucketRoute, isEnterpriseBucketPath } from './enterprise-bucket.js';
import { createEnterpriseAppShareRoute, isEnterpriseAppSharePath, type AppShareOrgMembership } from './enterprise-app-share.js';
import { SPACE_HOME_PATH, type SpaceHomeSnapshot } from './space-home-contract.js';
import { createOrgMarketApi, isOrgMarketPath, type OrgMarketApi } from './org-market-api.js';
import { createOrgMarketStore } from './org-market-store.js';
import { effectiveOrgStatus } from './enterprise-trial-clock.js';
import { defaultMembersSqlitePath } from './org-admin-store.js';
import { MEMBER_ORG_CODE_PATH } from '../api/rest-route-paths.js';
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { dirname, join } from "node:path";
import { OAuth2Client } from "google-auth-library";
import type { GoogleSignin } from "./google-signin.js";
import {
  createGoogleSignin,
  GoogleSignupRateLimitedError,
} from "./google-signin.js";
import { getSecretAsync } from "../config/secrets/index.js";
import { corsPreflight } from "../api/json-response.js";
import {
  createMemberStore,
  type MemberStore,
  type MemberSignupIntent,
  type MemberNewsletterPreferenceInput,
  type OwnerUnlockOutcome,
} from "./member-store.js";
import {
  OWNER_UNLOCK_ATTEMPT_LIMIT,
  OWNER_UNLOCK_ATTEMPT_WINDOW_MS,
  OWNER_UNLOCK_CODE_MAX_CHARS,
  OWNER_UNLOCKABLE_HANDLES,
  checkOwnerUnlockCode,
} from "./member-owner-unlock.js";
import {
  createAppLifecycleStore,
  type AppLifecycleStore,
} from "../apps/app-db.js";
import type { MemberAppSlot } from "./member-store.js";
import type { VerifiedAppOwner } from "../apps/app-host.js";
import type { GraphCapabilityRegistry } from "../../graph-runner/capabilities.js";
import { createMemberTokenApi } from "./member-token-api.js";
import { createMemberByokRoute } from "./member-byok-route.js";
import { createMemberConnectEntry } from "./member-connect-entry-api.js";
import type { MemberAccessMatch } from "./member-store.js";
import {
  KCB_EVENT_CODE,
  KCB_TRY_EXAMPLES,
  KCB_TRY_MAX_ATTEMPTS,
  KCB_TRY_MAX_INPUT_CHARS,
  runKcbTryExample,
  type KcbTryExampleId,
} from "./kcb-try.js";
import { runKcbTryWithinDeadline } from "./kcb-try-deadline.js";
import { debug } from "../../debug/log.js";
import { renderMemberHomePage } from "./member-home-page.js";
import { PUBLIC_HANDLE_HOME, publicHandleHome } from "./public-handle-home.js";
import { renderMemberHandlePage } from "./member-handle-page.js";
import { nexusRootDir } from "../paths.js";
import { sessionRoot } from "../../session/index.js";
import {
  createMemberSessionService,
  MEMBER_SESSION_ID,
  MemberSessionAccessError,
  type MemberSessionService,
} from "./member-sessions.js";
import { createMemberCloudBackupRoute } from "./member-cloud-backup-route.js";
import { slugFromName, suggestAlternatives } from "./member-handle-suggest.js";
import { personalSpaceAppOrigin, personalSpaceHost } from "../../members/personal-space.js";
import {
  createDeploymentGrantRoute,
  type DeploymentGrantRouteOptions,
} from "./deployment-grant-route.js";
import {
  createDeploymentApprovalRoute,
  type DeploymentApprovalRouteOptions,
} from "./deployment-approval-route.js";

export const MEMBER_GOOGLE_CALLBACK_PATH = "/v1/members/oauth/google/callback";
// Source: OP #16901, 2026-11-12 19:01 KST. Signup admission is separate from the 11/14 draw eligibility window.
export const KCB_SIGNUP_WINDOW = {
  startsAt: "2026-11-12T10:00:00Z",
  endsAt: "2026-11-30T15:00:00Z",
  maxUses: 300, // Source: #16901, fixed 300-use signup code through 11/30 KST.
} as const;
type CallbackPhase =
  | "state"
  | "google"
  | "member-register"
  | "member-slot"
  | "app-auth-code"
  | "response";

function callbackFailureCode(phase: CallbackPhase, error: unknown): string {
  if (phase === "state") return "state-missing";
  if (phase === "member-register") return "member-register";
  if (phase === "member-slot" || phase === "app-auth-code")
    return "member-slot";
  if (phase === "response") return "callback-response";
  const message = error instanceof Error ? error.message : "";
  if (message === "Google OAuth state expired, invalid, or already used")
    return "state-mismatch";
  if (message === "Google OAuth code exchange failed") return "code-exchange";
  if (message === "Google OAuth token response invalid") return "token-invalid";
  if (message === "Google identity lookup failed") return "identity-lookup";
  if (message === "Google account must have a verified email")
    return "identity-invalid";
  if (
    message === "Google OAuth client is not configured" ||
    message === "Google OAuth state encryption key is not configured"
  )
    return "provider-config";
  if (message === "invalid Google OAuth callback") return "callback-invalid";
  if (
    message === "native callback contract is invalid or no longer allowlisted"
  )
    return "native-contract";
  return "google-unavailable";
}

function callbackFailed(
  request: Request,
  webOrigin: string,
  reason: string,
): Response {
  // Only fixed stage codes enter logs and responses; never serialize credentials or identities.
  debug.log("members", "oauth-callback-failed", { reason }, { level: "warn" });
  const failed = json({ error: reason }, 401);
  failed.headers.append("set-cookie", expiredStateCookie());
  return withCors(request, failed, webOrigin);
}
const MEMBER_COOKIE = "__Host-elanous_member_session";
const OAUTH_STATE_COOKIE = "__Host-elanous_member_oauth_state";
const MAX_BODY_BYTES = 16 * 1024;
const APP_AUTH_CODE_TTL_MS = 2 * 60_000;
const APP_SLOT_EXCHANGE_PATH = "/v1/members/app-slot/exchange";

export function normalizeMemberSignupNetworkKey(address: string): string {
  const value =
    address
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .split("%")[0] ?? "";
  if (isIP(value) === 4) return `ipv4:${value}`;
  if (isIP(value) !== 6) return "unknown";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped && isIP(mapped[1]!) === 4) return `ipv4:${mapped[1]}`;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  const normalized =
    dotted && isIP(dotted[1]!) === 4
      ? value.slice(0, -dotted[1]!.length) +
        dotted[1]!
          .split(".")
          .map(Number)
          .reduce((groups, octet, index) => {
            if (index % 2 === 0) groups.push(octet << 8);
            else groups[groups.length - 1] = groups[groups.length - 1]! | octet;
            return groups;
          }, [] as number[])
          .map((group) => group.toString(16))
          .join(":")
      : value;
  const [left = "", right = ""] = normalized.split("::");
  const leftGroups = left ? left.split(":") : [];
  const rightGroups = right ? right.split(":") : [];
  const groups = normalized.includes("::")
    ? [
        ...leftGroups,
        ...Array(Math.max(0, 8 - leftGroups.length - rightGroups.length)).fill(
          "0",
        ),
        ...rightGroups,
      ]
    : normalized.split(":");
  if (groups.length !== 8) return "unknown";
  // /48 coalesces privacy-address and delegated /56-/64 rotation within one subscriber allocation.
  return `ipv6:${groups
    .slice(0, 3)
    .map((group) => Number.parseInt(group, 16).toString(16).padStart(4, "0"))
    .join(":")}/48`;
}

export interface MembersApi {
  /** Shared graph capability providers may be injected for route adapters without changing route behavior. */
  readonly capabilityProviders?: GraphCapabilityRegistry;
  handle(request: Request, networkKey?: string): Promise<Response | undefined>;
  /** Private host resolver, not an HTTP identity lookup endpoint. */
  publicUserSlugForApp?(appSlug: string): string | null;
  handleToken?(request: Request): Promise<Response>;
  memberForScope?(
    request: Request,
    scope: string,
    audience?: string,
  ): MemberAccessMatch | null;
  /** Verified browser session binding. Only the token digest leaves this API. */
  sessionBinding?(request: Request): { memberId: string; sessionDigest: string } | null;
  /** Revalidate the exact issuing session after expiry or revocation before each grant use. */
  activeSessionDigest?(memberId: string, sessionDigest: string): boolean;
}

export interface OrgSignupRequestAlert {
  readonly requestId: string;
  readonly memberId: string;
  readonly memberName: string;
  readonly memberEmail: string;
  readonly companyName: string;
  readonly contactNote: string | null;
  readonly createdAt: string;
}

export interface MembersApiOptions {
  readonly enterpriseDbPath?: string;
  readonly store: MemberStore;
  /** ENT-SIGNUP-ORG-STEP: optional CEO alert hook fired when a member requests an enterprise space without a code. */
  readonly onOrgSignupRequest?: (alert: OrgSignupRequestAlert) => void | Promise<void>;
  /** Injected only by the isolated member backup route tests; production uses the member store and Nexus state root. */
  readonly cloudBackupRoute?: ReturnType<typeof createMemberCloudBackupRoute>;
  /** MEMBER-BYOK-KEYS: encrypted member-owned AI service keys & server proxy route. */
  readonly byokRoute?: ReturnType<typeof createMemberByokRoute>;
  /** Server grant ledger and live authorization adapters; absent adapters refuse all grant operations. */
  readonly deploymentGrants?: DeploymentGrantRouteOptions;
  readonly deploymentApprovals?: DeploymentApprovalRouteOptions;
  readonly google: GoogleSignin;
  /** Fixed post-signup destination, never accepted from request data. */
  readonly successRedirectUri: string;
  /** KCB QR members land on the try cards; ordinary signup keeps its configured destination. */
  readonly kcbSuccessRedirectUri?: string;
  /** Exact native callback URIs accepted from signup requests. */
  readonly appAuthRedirectUris?: readonly string[];
  /** Exact website origin allowed to use the member cookie cross-origin. */
  readonly webOrigin?: string;
  readonly now?: () => number;
  /** Where the owner unlock secret file path is read (ELANOUS_MEMBER_OWNER_UNLOCK_CODE_FILE); tests pass an isolated env. */
  readonly ownerUnlockEnv?: NodeJS.ProcessEnv;
  readonly appLifecycle?: AppLifecycleReader;
  /** Lazily resolve the lifecycle store so transient startup failures can recover on a later read. */
  readonly getAppLifecycle?: () => AppLifecycleReader;
  /** Verifies a native Google ID token and returns only its provider subject. */
  readonly verifyMobileGoogleIdToken?: (
    idToken: string,
  ) => Promise<string | null>;
  /** Issues an app-scoped session after the member and app slot have been resolved server-side. */
  readonly issueOwnerSession?: (
    appId: string,
    memberId: string,
  ) => { readonly sessionToken: string; readonly expiresAt: string };
  /** MEMBER-CONNECT-NO-MOUNT — is this app slug mounted on this host's app host? When it says false, `member connect`
   * exchange issues the session from the member and their slot (store) instead of the mounted app. Absent = mounted. */
  readonly appMounted?: (appSlug: string) => boolean;
  readonly resolveVerifiedOwner?: (
    appSlug: string,
    sessionCredential: string,
    members: Pick<MemberStore, "memberPlanForMember"> &
      Partial<Pick<MemberStore, "publicUserSlugForMember">>,
  ) => VerifiedAppOwner | null;
  readonly resolveVerifiedMemberOwner?: (
    sessionCredential: string,
    members: Pick<MemberStore, "memberPlanForMember"> &
      Partial<Pick<MemberStore, "publicUserSlugForMember">>,
  ) => VerifiedAppOwner | null;
  readonly publicAppUrl?: (slot: MemberAppSlot) => string | null;
  /** Asks the relay to pin this member's claimed handle to this host. Never blocks or fails the claim. */
  readonly pinPublicHandle?: (handle: string, memberId: string) => void;
  readonly webChatServing?: (input: {
    appSlug: string;
    handle: string;
    /** OP #105017 ③: relay 질의에 회원 M 이 함께 가서 소유 대조가 가능하다. */
    memberId: string;
  }) => boolean;
  /** WEBCHAT-SESSION-HANDOFF — 회원 세션으로 일회용 핸드오프 토큰(60초 · 회원 결속)을 발급해 bare 핸들 원점 교환 URL 을 돌려준다. */
  readonly webChatHandoff?: {
    /** WEBCHAT-SESSION-HANDOFF — 진입 라우트가 부르는 발급 시임. FU ⓑ
     * (#39056): 활성 핀 확인 뒤에만 발급된다(undefined → 503). 원본 세션
     * 토큰은 이 시임과 원장을 거치지 않는다(원장 메모리 최소화). */
    issue: (input: {
      handle: string;
      memberId: string;
    }) => string | undefined;
    /** HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056) — 회원 세션 폐기 → 파생
     * 웹채팅 세션 폐기 체인(원장 노출). */
    revokeDerivedForMember: (memberId: string) => void;
  };
  /** Shared provider registry for graph-backed member route adapters. */
  readonly capabilityProviders?: GraphCapabilityRegistry;
  /** Private credential for the aggregate-only newsletter endpoint. */
  readonly getNewsletterCountToken?: () => Promise<string | undefined>;
  readonly runTryExample?: (
    exampleId: KcbTryExampleId,
    input: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  /** Server-owned member session ledger. Absent means the route fails closed. */
  readonly memberSessions?: MemberSessionService;
  readonly openMemberSessions?: () => MemberSessionService;
}

export class GoogleMobileVerificationUnavailableError extends Error {
  constructor() {
    super("Google ID-token verification service is unavailable");
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function newsletterPreferenceInput(
  body: unknown,
): MemberNewsletterPreferenceInput | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some((key) => !["choice", "revision"].includes(key)))
    return null;
  if (
    (value.choice !== "opted_in" && value.choice !== "declined") ||
    value.revision !== "newsletter-v1"
  )
    return null;
  return { choice: value.choice, revision: "newsletter-v1" };
}

function equalToken(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function memberInviteLink(webOrigin: string, publicId: string): string {
  return new URL(`/r/${encodeURIComponent(publicId)}`, webOrigin).toString();
}

/**
 * MEMBER-JOURNEY S1: first code value that is non-empty after trimming. The notice line
 * (server-rendered) and the submit POST (browser script) must pick the invite code with the
 * same rule, so this function's own source is embedded into the page script — one definition,
 * executed on both sides. Must stay free of outer-scope references so `toString()` keeps
 * emitting standalone browser-runnable JS after the deploy build.
 */
function inviteCodeFrom(values: readonly (string | null)[]): string {
  for (const value of values) {
    const trimmed = (value ?? "").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function legacyMemberInviteLink(
  webOrigin: string,
  referralCode: string,
): string {
  const invite = new URL("/app/signup", webOrigin);
  invite.searchParams.set("referralCode", referralCode);
  return invite.toString();
}

/** The lifecycle ledger as the member API uses it: it records the creation, and (when it can) tells whether an app has been used yet. */
type AppLifecycleReader = Pick<AppLifecycleStore, "ensureCreated"> &
  Partial<Pick<AppLifecycleStore, "events">>;

/** The request body of a POST that may legitimately have none (an empty body is `undefined`; anything else must be JSON). */
async function readOptionalJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES)
    throw new Error("body-too-large");
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES)
    throw new Error("body-too-large");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("invalid-json");
  }
}

async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY_BYTES)
    throw new Error("body-too-large");
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES)
    throw new Error("body-too-large");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("invalid-json");
  }
}

function signupIntent(body: unknown): MemberSignupIntent | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          "consents",
          "referrerMemberId",
          "legacyPublicId",
          "referralCode",
          "eventCode",
          "orgCode",
          "orgSignupRequest",
          "appRedirectUri",
          "appCodeChallenge",
          "newsletterPreference",
        ].includes(key),
    )
  )
    return null;
  if (
    !value.consents ||
    typeof value.consents !== "object" ||
    Array.isArray(value.consents)
  )
    return null;
  const raw = value.consents as Record<string, unknown>;
  if (
    Object.keys(raw).some((key) => !["privacy", "terms"].includes(key)) ||
    typeof raw.privacy !== "string" ||
    !raw.privacy.trim() ||
    typeof raw.terms !== "string" ||
    !raw.terms.trim()
  )
    return null;
  if (
    value.referralCode !== undefined &&
    (typeof value.referralCode !== "string" || value.referralCode.length > 80)
  )
    return null;
  if (
    value.referrerMemberId !== undefined &&
    (typeof value.referrerMemberId !== "string" ||
      !/^[a-z][a-z0-9_]{2,29}$/.test(value.referrerMemberId))
  )
    return null;
  if (
    value.legacyPublicId !== undefined &&
    (typeof value.legacyPublicId !== "string" ||
      !/^em_[A-Za-z0-9_-]{3,80}$/.test(value.legacyPublicId))
  )
    return null;
  if (
    [value.referrerMemberId, value.legacyPublicId, value.referralCode].filter(
      (item) => item !== undefined,
    ).length > 1
  )
    return null;
  if (
    value.eventCode !== undefined &&
    (typeof value.eventCode !== "string" || value.eventCode.length > 80)
  )
    return null;
  if (
    value.orgCode !== undefined &&
    (typeof value.orgCode !== "string" ||
      !/^[A-Za-z0-9_-]{3,80}$/.test(value.orgCode.trim()))
  )
    return null;
  let orgSignupRequest: MemberSignupIntent["orgSignupRequest"];
  if (value.orgSignupRequest !== undefined) {
    if (
      !value.orgSignupRequest ||
      typeof value.orgSignupRequest !== "object" ||
      Array.isArray(value.orgSignupRequest)
    )
      return null;
    const req = value.orgSignupRequest as Record<string, unknown>;
    if (
      Object.keys(req).some(
        (key) => !["companyName", "contactNote"].includes(key),
      ) ||
      typeof req.companyName !== "string" ||
      !req.companyName.trim() ||
      req.companyName.trim().length > 120 ||
      (req.contactNote !== undefined &&
        (typeof req.contactNote !== "string" || req.contactNote.length > 300))
    )
      return null;
    orgSignupRequest = {
      companyName: req.companyName.trim(),
      ...(typeof req.contactNote === "string" && req.contactNote.trim()
        ? { contactNote: req.contactNote.trim() }
        : {}),
    };
  }
  if (value.orgCode !== undefined && orgSignupRequest !== undefined)
    return null;
  if (
    value.appRedirectUri !== undefined &&
    (typeof value.appRedirectUri !== "string" ||
      value.appRedirectUri.length > 512)
  )
    return null;
  if (
    value.appCodeChallenge !== undefined &&
    (typeof value.appCodeChallenge !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(value.appCodeChallenge))
  )
    return null;
  if (
    (value.appRedirectUri === undefined) !==
    (value.appCodeChallenge === undefined)
  )
    return null;
  const newsletterPreference =
    value.newsletterPreference === undefined
      ? undefined
      : newsletterPreferenceInput(value.newsletterPreference);
  if (value.newsletterPreference !== undefined && !newsletterPreference)
    return null;
  return {
    consents: { privacy: raw.privacy.trim(), terms: raw.terms.trim() },
    ...(typeof value.referrerMemberId === "string"
      ? { referrerMemberId: value.referrerMemberId }
      : {}),
    ...(typeof value.legacyPublicId === "string"
      ? { legacyPublicId: value.legacyPublicId }
      : {}),
    ...(newsletterPreference ? { newsletterPreference } : {}),
    ...(typeof value.referralCode === "string" && value.referralCode.trim()
      ? { referralCode: value.referralCode.trim() }
      : {}),
    ...(typeof value.eventCode === "string" && value.eventCode.trim()
      ? { eventCode: value.eventCode.trim() }
      : {}),
    ...(typeof value.orgCode === "string" && value.orgCode.trim()
      ? { orgCode: value.orgCode.trim().toUpperCase() }
      : {}),
    ...(orgSignupRequest ? { orgSignupRequest } : {}),
    ...(typeof value.appRedirectUri === "string" && value.appRedirectUri.trim()
      ? { appRedirectUri: value.appRedirectUri.trim() }
      : {}),
    ...(typeof value.appCodeChallenge === "string"
      ? { appCodeChallenge: value.appCodeChallenge }
      : {}),
  };
}

function validAppAuthRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "elanous:" &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      url.toString() === value
    );
  } catch {
    return false;
  }
}

function sessionFromCookie(request: Request): string | null {
  const cookie = request.headers.get("cookie") ?? "";
  const token = cookie
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${MEMBER_COOKIE}=`))
    ?.slice(MEMBER_COOKIE.length + 1);
  if (!token) return null;
  try {
    return decodeURIComponent(token);
  } catch {
    return null;
  }
}

function cookieValue(request: Request, name: string): string | null {
  const value = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function cookie(token: string, maxAgeSeconds: number): string {
  return `${MEMBER_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function expiredCookie(): string {
  return `${MEMBER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

function stateCookie(value: string, maxAgeSeconds: number): string {
  return `${OAUTH_STATE_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function expiredStateCookie(): string {
  return `${OAUTH_STATE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

function publicAppSlot(
  slot: MemberAppSlot,
  publicUrl: string | null,
): {
  appId: string;
  appSlug: string;
  templateSlug: string;
  createdAt: string;
  url: string | null;
} {
  return {
    appId: slot.appId,
    appSlug: slot.appSlug,
    templateSlug: slot.templateSlug,
    createdAt: slot.createdAt,
    url: publicUrl,
  };
}

function withCors(
  request: Request,
  response: Response,
  webOrigin: string,
): Response {
  if (request.headers.get("origin") !== webOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", webOrigin);
  headers.set("access-control-allow-credentials", "true");
  headers.append("vary", "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Signup and the small authenticated member surface. Provider data and token values never enter responses. */
export function createMembersApi(options: MembersApiOptions): MembersApi {
  const callback = new URL(options.google.redirectUri);
  if (
    callback.pathname !== MEMBER_GOOGLE_CALLBACK_PATH ||
    callback.search ||
    callback.hash ||
    (callback.protocol !== "https:" && callback.hostname !== "localhost")
  ) {
    throw new Error(
      `Google OAuth redirect URI must be a fixed HTTPS URL at ${MEMBER_GOOGLE_CALLBACK_PATH}`,
    );
  }
  const success = new URL(options.successRedirectUri);
  if (success.protocol !== "https:" && success.hostname !== "localhost")
    throw new Error("member success redirect must use HTTPS");
  const webOrigin = options.webOrigin ?? success.origin;
  if (
    new URL(webOrigin).origin !== webOrigin ||
    (new URL(webOrigin).protocol !== "https:" &&
      new URL(webOrigin).hostname !== "localhost")
  ) {
    throw new Error("member web origin must be a fixed HTTPS origin");
  }
  // Recheck on click too. A key can be revoked or the relay disconnected since rendering.
  function canEnterWebChat(memberId: string, handle: string, linked: boolean): boolean {
    if (!linked || !options.webChatHandoff) return false;
    const slot = options.store.appSlotForMember(memberId);
    return !!slot && options.webChatServing?.({ appSlug: slot.appSlug, handle, memberId }) === true;
  }

  const kcbSuccess = new URL(
    options.kcbSuccessRedirectUri ?? "/app/board/",
    webOrigin,
  );
  if (kcbSuccess.origin !== webOrigin)
    throw new Error("KCB success redirect must share the member web origin");
  const appAuthRedirectUris = new Set(options.appAuthRedirectUris ?? []);
  if ([...appAuthRedirectUris].some((uri) => !validAppAuthRedirectUri(uri)))
    throw new Error(
      "app auth redirects must be exact allowlisted elanous:// URIs",
    );
  const now = options.now ?? Date.now;
  const enterpriseNow = () => new Date(now());
  const authenticateEnterpriseMember = (request: Request) => {
    const token = sessionFromCookie(request);
    const member = token ? options.store.memberForSession(token, enterpriseNow().toISOString()) : null;
    return member && options.store.activeForAuth(member.id) ? { memberId: member.id } : null;
  };
  let enterpriseMarket: OrgMarketApi | undefined;
  const enterpriseBucket = options.enterpriseDbPath ? createEnterpriseBucketRoute({
    dbPath: options.enterpriseDbPath,
    memberStore: options.store,
    authenticateMember(request) {
      const authorization = request.headers.get('authorization');
      if (!authorization?.startsWith('Bearer aps_')) {
        const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : sessionFromCookie(request);
        const member = token ? options.store.memberForSession(token, enterpriseNow().toISOString()) : null;
        return member && options.store.activeForAuth(member.id) ? member : null;
      }
      // Connected app sessions may transfer only pinned recipe artifacts through this new door.
      if (!/^\/v1\/orgs\/[^/]+\/bucket\/files\/recipes\/web\/[a-f0-9]{64}\.json$/.test(new URL(request.url).pathname)) return null;
      try {
        const token = authorization.slice(7);
        const connected = connectSessionOwner(token, null);
        const owner = connected === undefined ? options.resolveVerifiedMemberOwner?.(token, options.store) : connected;
        return owner && options.store.activeForAuth(owner.memberId) ? { id: owner.memberId } : null;
      } catch { return null; }
    },
    now: enterpriseNow,
    membershipPort: {
      membershipForMember(memberId, orgKey) {
        const org = options.store.getOrg(orgKey);
        if (!org || org.status === 'suspended') return null;
        const membership = options.store.listOrgsForMember(memberId).find(row => row.orgId === org.id);
        return membership ? {
          orgId: org.id, memberId, role: membership.role,
          status: effectiveOrgStatus(org, now()) === 'grace' ? 'grace' : 'active',
        } : null;
      },
    },
  }) : undefined;
  // ENT-APP-SHARE-DAEMON-WIRE: enterprise app sharing rides the same switch as the bucket and market —
  // one enterprise ledger directory, member sessions from this store, sharing gated on app-slot ownership.
  const enterpriseAppShare = options.enterpriseDbPath ? createEnterpriseAppShareRoute({
    memberStore: options.store,
    dbPath: options.enterpriseDbPath === ':memory:'
      ? ':memory:'
      : join(dirname(options.enterpriseDbPath), 'enterprise-app-share.sqlite'),
    appOwner: (appSlug) => options.store.appSlotBySlug(appSlug)?.memberId ?? null,
    // Personal apps from the member's own slots (kept across org join/leave).
    personalAppsForMember: (memberId) => options.store.appSlotsForMember(memberId).map((slot) => ({
      appSlug: slot.appSlug, title: slot.appSlug, appUrl: options.publicAppUrl?.(slot) ?? '',
    })),
    // Same effective status as bucket and space home: an expired trial is grace (read-only), suspended is revoked.
    orgPort: (() => {
      const membershipForMember = (memberId: string, orgKey: string): AppShareOrgMembership | null => {
        const org = options.store.getOrg(orgKey);
        if (!org) return null;
        const membership = options.store.listOrgsForMember(memberId).find(row => row.orgId === org.id);
        if (!membership) return null;
        const status = effectiveOrgStatus(org, now());
        return { orgId: org.id, memberId, role: membership.role,
          status: status === 'suspended' ? 'revoked' : status === 'grace' ? 'grace' : 'active' };
      };
      return {
        membershipForMember,
        membershipsForMember: (memberId: string) => options.store.listOrgsForMember(memberId).flatMap((row) => {
          const resolved = membershipForMember(memberId, row.orgId);
          return resolved ? [resolved] : [];
        }),
      };
    })(),
    now: enterpriseNow,
  }) : undefined;
  const ownerUnlockEnv = options.ownerUnlockEnv ?? process.env;
  const cloudBackupRoute =
    options.cloudBackupRoute ??
    createMemberCloudBackupRoute({ memberStore: options.store });
  const byokRoute =
    options.byokRoute ??
    createMemberByokRoute({
      memberStore: options.store,
      now: () => new Date(now()),
    });
  const deploymentGrantRoute = createDeploymentGrantRoute(
    options.deploymentGrants ?? {},
  );
  const deploymentApprovalRoute = createDeploymentApprovalRoute(
    options.deploymentApprovals ?? {},
  );
  const tokens = createMemberTokenApi({ store: options.store, now });
  /** MEMBER-CONNECT-NO-MOUNT — owner for a store-issued connect session; undefined = not such a session (fall through). */
  const connectSessionOwner = (
    bearer: string,
    appSlug: string | null,
  ): { memberId: string; userSlug?: string; plan?: string; entitlements?: Readonly<Record<string, unknown>> } | null | undefined => {
    const found = options.store.memberForConnectSession?.(
      bearer,
      new Date(now()).toISOString(),
    );
    if (!found) return undefined;
    const slot =
      options.store.appSlotById?.(found.memberId, found.appId) ??
      options.store.appSlotForMember(found.memberId);
    if (!slot || slot.memberId !== found.memberId || slot.appId !== found.appId) return null;
    if (appSlug && slot.appSlug !== appSlug) return null;
    const plan = options.store.memberPlanForMember(found.memberId);
    const userSlug = options.store.publicUserSlugForMember(found.memberId);
    return {
      memberId: found.memberId,
      ...(userSlug ? { userSlug } : {}),
      ...(plan ? { plan: plan.plan, entitlements: plan.entitlements } : {}),
    };
  };
  const connectEntry = createMemberConnectEntry({
    store: options.store,
    origin: callback.origin,
    now,
    enabled: Boolean(
      (options.issueOwnerSession || options.store.issueMemberConnectSession) &&
        options.store.createAppAuthCode,
    ),
    // MEMBER-CONNECT-APPROVE-HOME: a browser without a member session gets guidance, not a bare 401.
    loginUrl: new URL("/members/", webOrigin).toString(),
    homeUrl: new URL("/v1/members/home", callback.origin).toString(),
    memberForRequest: (request) => {
      try {
        const token = sessionFromCookie(request);
        return token
          ? (options.store.memberForSession(
              token,
              new Date(now()).toISOString(),
            )?.id ?? null)
          : null;
      } catch {
        return null;
      }
    },
  });
  let resolvedAppLifecycle: AppLifecycleReader | undefined;
  let hasResolvedAppLifecycle = false;
  const appLifecycleStore = (): AppLifecycleReader | undefined => {
    if (hasResolvedAppLifecycle) return resolvedAppLifecycle;
    const lifecycle = options.getAppLifecycle?.() ?? options.appLifecycle;
    if (lifecycle) {
      resolvedAppLifecycle = lifecycle;
      hasResolvedAppLifecycle = true;
    }
    return lifecycle;
  };
  const publicSlot = (slot: MemberAppSlot) => {
    const userSlug = options.store.publicUserSlugForMember(slot.memberId);
    return {
      ...publicAppSlot(
        slot,
        userSlug
          ? personalSpaceAppOrigin(userSlug, slot.appSlug)
          : (options.publicAppUrl?.(slot) ?? null),
      ),
      userSlug,
    };
  };
  const ensureAppSlotLifecycle = (slot: MemberAppSlot | null): MemberAppSlot | null => {
    if (slot) {
      // The member DB keeps the event as an outbox. Replaying this stable creation event repairs
      // a prior lifecycle-store outage without creating another app or copying template data.
      try {
        appLifecycleStore()?.ensureCreated(slot.lifecycleEvent);
      } catch {
        /* the outbox event is retried on the next member read */
      }
    }
    return slot;
  };
  const synchronizeAppSlot = (memberId: string): MemberAppSlot | null =>
    ensureAppSlotLifecycle(options.store.appSlotForMember(memberId));

  return {
    ...(options.capabilityProviders
      ? { capabilityProviders: options.capabilityProviders }
      : {}),
    publicUserSlugForApp: (appSlug) =>
      options.store.publicUserSlugForApp(appSlug),
    handleToken: (request) => tokens.handle(request),
    memberForScope: (request, scope, audience) =>
      tokens.memberForScope(request, scope, audience),
    sessionBinding: (request) => {
      const token = sessionFromCookie(request);
      const member = token ? options.store.memberForSession(token) : null;
      return member && token && options.store.activeForAuth(member.id)
        ? { memberId: member.id, sessionDigest: createHash('sha256').update(token).digest('hex') } : null;
    },
    activeSessionDigest: (memberId, sessionDigest) => options.store.activeSessionDigest(memberId, sessionDigest),
    async handle(request, networkKey = "unknown") {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === RECIPE_BUCKET_PATH || path.startsWith(RECIPE_BUCKET_PATH + '/')) {
        if (request.headers.get('origin') !== webOrigin && request.method !== 'GET')
          return json({ error: 'origin-not-allowed' }, 403);
        if (request.method === 'OPTIONS') return withCors(request, corsPreflight('GET, POST, PUT, OPTIONS'), webOrigin);
        let body: unknown = {};
        try { if (request.method === 'POST' || request.method === 'PUT') body = await readJson(request); }
        catch { return json({ error: 'invalid-body' }, 400); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'invalid-body' }, 400);
        const auth = authenticateEnterpriseMember(request);
        if (!auth) return json({ error: 'authentication-required' }, 401);
        const root = options.enterpriseDbPath && options.enterpriseDbPath !== ':memory:'
          ? dirname(options.enterpriseDbPath) : nexusRootDir();
        const response = recipeBucketRequest(request, auth.memberId, body as Record<string, unknown>, join(root, 'recipe-buckets.sqlite'));
        debug.log('browser.recipe-bucket', 'request', { method: request.method, status: response.status });
        return withCors(request, response, webOrigin);
      }
      if (enterpriseBucket && isEnterpriseBucketPath(path)) {
        if (request.method === 'OPTIONS') {
          if (request.headers.get('origin') !== webOrigin) return new Response(null, { status: 403 });
          return withCors(request, corsPreflight('GET, PUT, DELETE, OPTIONS'), webOrigin);
        }
        if (request.method !== 'GET' && request.headers.get('origin') !== webOrigin &&
            request.headers.get('origin') !== callback.origin && request.headers.has('cookie')) {
          return json({ error: 'origin-not-allowed' }, 403);
        }
        const response = await enterpriseBucket.handle(request);
        return response && withCors(request, response, webOrigin);
      }
      if (enterpriseAppShare && isEnterpriseAppSharePath(path)) {
        if (request.method === 'OPTIONS') {
          if (request.headers.get('origin') !== webOrigin) return new Response(null, { status: 403 });
          return withCors(request, corsPreflight('GET, POST, DELETE, OPTIONS'), webOrigin);
        }
        // Cookie-carrying writes only from the member web origin (or this API's own origin) — no cross-site share.
        if (request.method !== 'GET' && request.headers.get('origin') !== webOrigin &&
            request.headers.get('origin') !== callback.origin && request.headers.has('cookie')) {
          return json({ error: 'origin-not-allowed' }, 403);
        }
        const response = await enterpriseAppShare.handle(request);
        return response && withCors(request, response, webOrigin);
      }
      const marketRoute = options.enterpriseDbPath && isOrgMarketPath(path);
      if (path === SPACE_HOME_PATH || marketRoute) {
        const respond = (response: Response) => withCors(request, response, webOrigin);
        if (request.method === 'OPTIONS') {
          if (request.headers.get('origin') !== webOrigin) return new Response(null, { status: 403 });
          return respond(corsPreflight('GET, OPTIONS'));
        }
        if (request.method !== 'GET') return respond(json({ error: 'method-not-allowed' }, 405));
        const member = authenticateEnterpriseMember(request);
        if (!member) return respond(json({ error: 'unauthorized' }, 401));
        if (marketRoute) {
          enterpriseMarket ??= createOrgMarketApi({
            store: createOrgMarketStore({ dbPath: options.enterpriseDbPath!, now: enterpriseNow }),
            authenticateMember: authenticateEnterpriseMember,
            publicOrigin: callback.origin,
          });
          const response = await enterpriseMarket.handle(request);
          return response && respond(response);
        }
        const snapshot: SpaceHomeSnapshot = {
          defaultSpaceId: 'personal',
          spaces: [{
            id: 'personal',
            kind: 'personal',
            slug: 'personal',
            displayName: 'Personal Space',
            apps: options.store.appSlotsForMember(member.memberId).map(({ appSlug }) => ({
              slug: appSlug, name: appSlug, kind: 'web-app', sharedScope: 'private',
            })),
          }, ...options.store.listOrgsForMember(member.memberId).flatMap((membership) => {
            const org = options.store.getOrg(membership.orgId);
            if (!org) return [];
            return [{
              id: org.id,
              kind: 'org' as const,
              slug: org.slug,
              displayName: org.displayName,
              role: membership.role,
              plan: org.plan,
              status: effectiveOrgStatus(org, now()),
              trialEndsAt: org.trialEndsAt,
              storage: enterpriseBucket?.storageForOrg(org.id) ?? null,
              apps: [],
            }];
          })],
        };
        return respond(json(snapshot, 200));
      }
      if (
        !path.startsWith("/v1/members") &&
        !path.startsWith("/v1/member/keys") &&
        !path.startsWith("/v1/member/tokens")
      )
        return undefined;
      const approvalResponse = await deploymentApprovalRoute.handle(request);
      if (approvalResponse) return approvalResponse;
      const grantResponse = await deploymentGrantRoute.handle(request);
      if (grantResponse) return grantResponse;
      const connectResponse = await connectEntry.handle(
        request,
        normalizeMemberSignupNetworkKey(networkKey),
      );
      if (connectResponse) return connectResponse;
      const origin = request.headers.get("origin");
      const orgConnectBearer = path === MEMBER_ORG_CODE_PATH && !origin && !request.headers.has("cookie")
        ? /^Bearer (aps_[A-Za-z0-9_-]+)$/.exec(request.headers.get("authorization") ?? "")?.[1]
        : undefined;
      // Native PKCE consumers may issue their own connector key. This exception
      // grants no cookie access and does not apply to key listing or management.
      const appKeyBearer =
        path === "/v1/member/keys" && request.method === "POST"
          ? /^Bearer\s+(aps_[A-Za-z0-9_-]+)$/i.exec(
              request.headers.get("authorization") ?? "",
            )?.[1]
          : undefined;
      if (
        request.method === "OPTIONS" &&
        (path.startsWith("/v1/member/keys") ||
          path.startsWith("/v1/member/tokens") ||
          byokRoute.matches(path))
      ) {
        if (origin !== webOrigin) return new Response(null, { status: 403 });
        return withCors(
          request,
          corsPreflight("GET, POST, DELETE, OPTIONS"),
          webOrigin,
        );
      }
      // The native app login form is served by this API origin. Its same-origin signup
      // POST must work without granting that origin access to member cookie routes.
      const appLoginStartOrigin =
        path === "/v1/members" &&
        request.method === "POST" &&
        origin === callback.origin;
      // The member home (/v1/members/home) is served by this API origin too, and its «내 주소 두 가지» card writes the
      // app name with same-origin POSTs. Those two writes — and only those — also accept this API origin (OP 11-18
      // #85461: «이름 정하기» was refused 403 in production). Every other write (keys, tokens, deletion, handle…) keeps
      // the website origin only; a foreign origin stays 403; a request without Origin keeps today's rule.
      const memberHomeWrite =
        origin === callback.origin &&
        request.method === "POST" &&
        (path === "/v1/members/app-slot" ||
          path === "/v1/members/app-slot/name" ||
          path === MEMBER_ORG_CODE_PATH ||
          path === "/v1/members/logout");
      if (
        origin &&
        origin !== webOrigin &&
        !appLoginStartOrigin &&
        !memberHomeWrite &&
        !appKeyBearer &&
        request.method !== "GET"
      )
        return json({ error: "origin-not-allowed" }, 403);
      if (
        path === "/v1/members/secret-backups" ||
        path.startsWith("/v1/members/secret-backups/")
      ) {
        return withCors(
          request,
          (await cloudBackupRoute.handle(request))!,
          webOrigin,
        );
      }
      if (byokRoute.matches(path)) {
        return withCors(
          request,
          (await byokRoute.handle(request))!,
          webOrigin,
        );
      }
      if (
        path.startsWith("/v1/member/keys") ||
        path.startsWith("/v1/member/tokens")
      ) {
        const respond = (response: Response) =>
          withCors(request, response, webOrigin);
        const session = sessionFromCookie(request);
        const cookieMember = session
          ? options.store.memberForSession(
              session,
              new Date(now()).toISOString(),
            )
          : null;
        let appMemberId: string | undefined;
        try {
          appMemberId = appKeyBearer
            ? (options.store.memberForConnectSession?.(
                appKeyBearer,
                new Date(now()).toISOString(),
              )?.memberId ??
              options.resolveVerifiedMemberOwner?.(appKeyBearer, options.store)
                ?.memberId)
            : undefined;
        } catch {
          return respond(json({ error: "unauthorized" }, 401));
        }
        const memberCookies = (request.headers.get("cookie") ?? "")
          .split(";")
          .filter(
            (part) => part.trim().split("=", 1)[0]?.trim() === MEMBER_COOKIE,
          );
        const memberId =
          path === "/v1/member/keys" &&
          request.method === "POST" &&
          request.headers.has("authorization")
            ? appMemberId &&
              (memberCookies.length === 0 ||
                (memberCookies.length === 1 &&
                  cookieMember?.id === appMemberId))
              ? appMemberId
              : null
            : cookieMember?.id;
        const member =
          memberId && options.store.activeForAuth(memberId)
            ? { id: memberId }
            : null;
        if (!member) return respond(json({ error: "unauthorized" }, 401));
        if (path === "/v1/member/keys" && request.method === "GET")
          return respond(
            json({
              keys: options.store.listMemberKeys(member.id).map((key) => ({
                ...key,
                rotateUrl: `/v1/member/keys/${key.id}/rotate`,
                revokeUrl: `/v1/member/keys/${key.id}`,
              })),
            }),
          );
        if (path === "/v1/member/tokens" && request.method === "GET")
          return respond(
            json({ tokens: options.store.listMemberAccessTokens(member.id) }),
          );
        if (path === "/v1/member/keys" && request.method === "POST") {
          let body: unknown;
          try {
            body = await readJson(request);
          } catch {
            return respond(json({ error: "invalid-request" }, 400));
          }
          const name = (body as { name?: unknown } | null)?.name;
          if (
            !body ||
            typeof body !== "object" ||
            Array.isArray(body) ||
            Object.keys(body).length !== 1 ||
            typeof name !== "string" ||
            !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/.test(name)
          )
            return respond(json({ error: "invalid-request" }, 400));
          return respond(
            json(options.store.createMemberKey(member.id, name), 201),
          );
        }
        const keyPath = /^\/v1\/member\/keys\/([a-f0-9-]{36})(\/rotate)?$/.exec(
          path,
        );
        if (keyPath && request.method === "DELETE" && !keyPath[2])
          return respond(
            options.store.revokeMemberKey(member.id, keyPath[1]!)
              ? json({ revoked: true })
              : json({ error: "not-found" }, 404),
          );
        if (keyPath && request.method === "POST" && keyPath[2]) {
          try {
            return respond(
              json(options.store.rotateMemberKey(member.id, keyPath[1]!), 201),
            );
          } catch (error) {
            if (
              error instanceof Error &&
              error.message === "member key not found"
            )
              return respond(json({ error: "not-found" }, 404));
            return respond(json({ error: "unavailable" }, 503));
          }
        }
        const tokenPath = /^\/v1\/member\/tokens\/([a-f0-9-]{36})$/.exec(path);
        if (tokenPath && request.method === "DELETE")
          return respond(
            options.store.revokeMemberAccessToken(member.id, tokenPath[1]!)
              ? json({ revoked: true })
              : json({ error: "not-found" }, 404),
          );
        return respond(json({ error: "method-not-allowed" }, 405));
      }
      if (
        request.method === "OPTIONS" &&
        [
          "/v1/members",
          "/v1/members/referral-code",
          "/v1/members/handle",
          "/v1/members/handle/check",
          "/v1/members/validate-code",
          "/v1/members/try",
          "/v1/members/newsletter-preference",
          "/v1/members/app-slot",
          "/v1/members/app-slot/name",
          "/v1/members/app-slot/name-check",
          "/v1/members/app-slot/session",
          APP_SLOT_EXCHANGE_PATH,
          "/v1/members/owner",
          "/v1/members/logout",
          MEMBER_GOOGLE_CALLBACK_PATH,
        ].includes(path)
      ) {
        if (origin !== webOrigin) return new Response(null, { status: 403 });
        return withCors(
          request,
          corsPreflight(
            path === "/v1/members/newsletter-preference" ||
              path === "/v1/members/handle"
              ? "GET, PUT, OPTIONS"
              : "GET, POST, DELETE, OPTIONS",
          ),
          webOrigin,
        );
      }
      if (
        path === "/v1/members" &&
        request.method === "GET" &&
        url.searchParams.get("flow") === "app-login"
      ) {
        const appRedirectUri = url.searchParams.get("appRedirectUri") ?? "";
        const appCodeChallenge = url.searchParams.get("appCodeChallenge") ?? "";
        if (
          url.searchParams.getAll("flow").length !== 1 ||
          url.searchParams.getAll("appRedirectUri").length !== 1 ||
          url.searchParams.getAll("appCodeChallenge").length !== 1 ||
          !appAuthRedirectUris.has(appRedirectUri) ||
          !/^[A-Za-z0-9_-]{43}$/.test(appCodeChallenge)
        ) {
          return withCors(
            request,
            json({ error: "invalid-app-login-start" }, 400),
            webOrigin,
          );
        }
        const scriptNonce = randomBytes(18).toString("base64url");
        // MEMBER-JOURNEY S1: an invite-link code is applied silently (the script reads it from the link); the page never prints it.
        // The notice line and the POST share inviteCodeFrom so they cannot disagree (JUD #116886).
        const inviteCode = inviteCodeFrom([
          url.searchParams.get("code"),
          url.searchParams.get("eventCode"),
        ]);
        const appliedInviteLine = inviteCode
          ? "<p data-invite-applied>초대 코드 적용됨</p>"
          : "";
        const page = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Elanous 회원 로그인</title><main><h1>Elanous 회원 로그인</h1><p>Google 계정으로 계속합니다.</p><form id="member-login"><label><input name="privacy" type="checkbox" required> 개인정보 처리에 동의합니다</label><label><input name="terms" type="checkbox" required> 이용약관에 동의합니다</label>${appliedInviteLine}<button type="submit">Google로 계속</button><p id="status" role="status"></p></form></main><script nonce="${scriptNonce}">(function(){const pickInviteCode=${inviteCodeFrom.toString()};const form=document.getElementById('member-login');const status=document.getElementById('status');form.addEventListener('submit',async function(event){event.preventDefault();const values=new FormData(form);const params=new URLSearchParams(location.search);status.textContent='Google 로그인으로 이동합니다…';try{const response=await fetch('/v1/members',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({consents:{privacy:values.get('privacy')==='on'?'privacy-v1':'',terms:values.get('terms')==='on'?'terms-v1':''},eventCode:pickInviteCode([params.get('code'),params.get('eventCode')]),appRedirectUri:params.get('appRedirectUri'),appCodeChallenge:params.get('appCodeChallenge')})});const body=await response.json();if(!response.ok||typeof body.authorizationUrl!=='string')throw new Error('start-failed');location.replace(body.authorizationUrl)}catch{status.textContent='로그인을 시작하지 못했습니다. 잠시 뒤 다시 시도해 주세요.'}})})();</script></html>`;
        return withCors(
          request,
          new Response(page, {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
              "content-security-policy": `default-src 'none'; script-src 'nonce-${scriptNonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
            },
          }),
          webOrigin,
        );
      }
      if (path === "/v1/members/oauth/google/callback") {
        if (request.method !== "GET")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        if (url.searchParams.has("error")) {
          const state = url.searchParams.get("state") ?? "";
          const denied = json({ error: "google-signin-denied" }, 400);
          denied.headers.append("set-cookie", expiredStateCookie());
          return withCors(request, denied, webOrigin);
        }
        const code = url.searchParams.get("code") ?? "";
        const state = url.searchParams.get("state") ?? "";
        if (!state || !/^[A-Za-z0-9_-]{1,128}$/.test(state)) {
          return callbackFailed(request, webOrigin, "state-invalid");
        }
        let phase: CallbackPhase = "state";
        try {
          const encryptedState = cookieValue(request, OAUTH_STATE_COOKIE);
          if (!encryptedState)
            throw new Error("Google OAuth state cookie missing");
          phase = "google";
          const result = await options.google.complete(
            code,
            state,
            encryptedState,
          );
          const { appRedirectUri, appCodeChallenge, ...memberIntent } =
            result.intent;
          if (
            Boolean(appRedirectUri) !== Boolean(appCodeChallenge) ||
            (appRedirectUri && !appAuthRedirectUris.has(appRedirectUri))
          )
            throw new Error(
              "native callback contract is invalid or no longer allowlisted",
            );
          phase = "member-register";
          const member = options.store.register(
            result.identity,
            memberIntent,
            new Date(now()).toISOString(),
            false,
          );
          if (member.orgSignupRequest) {
            const req = member.orgSignupRequest;
            debug.log("members.org", "signup-request-created", {
              requestId: req.id,
              memberId: member.id,
              companyName: req.companyName,
              status: req.status,
              notify: "ceo",
            });
            if (options.onOrgSignupRequest) {
              try {
                await options.onOrgSignupRequest({
                  requestId: req.id,
                  memberId: member.id,
                  memberName: member.name,
                  memberEmail: member.email,
                  companyName: req.companyName,
                  contactNote: req.contactNote,
                  createdAt: req.createdAt,
                });
              } catch {
                // Notification failure never blocks member signup completion.
              }
            }
          }
          if (appRedirectUri && appCodeChallenge) {
            phase = "member-slot";
            const nativeSlot = options.store.ensureNativeAppSlotForMember(
              member.id,
              new Date(now()).toISOString(),
            );
            if (!nativeSlot) throw new Error("member app slot is unavailable");
            synchronizeAppSlot(member.id);
            if (!options.issueOwnerSession || !options.store.createAppAuthCode)
              throw new Error("app-slot session issuer unavailable");
            const slot = options.store.appSlotForMember(member.id);
            if (!slot) throw new Error("member app slot is unavailable");
            const exchangeCode = randomBytes(32).toString("base64url");
            const expiresAt = new Date(
              now() + APP_AUTH_CODE_TTL_MS,
            ).toISOString();
            phase = "app-auth-code";
            options.store.createAppAuthCode!(
              {
                code: exchangeCode,
                state,
                codeChallenge: appCodeChallenge,
                memberId: member.id,
                appId: slot.appId,
                expiresAt,
              },
              new Date(now()).toISOString(),
            );
            phase = "response";
            const appCallback = new URL(appRedirectUri);
            appCallback.searchParams.set("code", exchangeCode);
            appCallback.searchParams.set("state", state);
            const response = new Response(null, {
              status: 303,
              headers: {
                location: appCallback.toString(),
                "cache-control": "no-store",
              },
            });
            response.headers.append("set-cookie", expiredStateCookie());
            return withCors(request, response, webOrigin);
          }
          // Registration commits the session before the web redirect. A lifecycle retry
          // must not prevent delivery of the authenticated home session.
          phase = "response";
          const session = member.session;
          const currentSignupIsKcb =
            memberIntent.eventCode?.replace(/[\s_-]/g, "").toUpperCase() ===
            KCB_EVENT_CODE;
          // MEMBER-PUBLIC-URL-AUTO (0.4.17): a brand-new member without a handle leaves signup with one — the
          // Google account ID (the Gmail local part; the display name when it leaves too little) as the base,
          // numeric suffixes (1, 2, …) when taken. The native app path returned earlier; this is the web-signup
          // branch only. Best-effort and fail-open: exhaustion or a claim error leaves the manual confirmation
          // page as before. Never blocks the authenticated session.
          if (
            !currentSignupIsKcb &&
            options.store.handleForMember(member.id) === null
          ) {
            try {
              const emailLocalPart = member.email.split("@")[0] ?? "";
              // OP boundary #409947: the Google account ID — the Gmail local part — is the base;
              // the display name stays as the fallback when the local part leaves too little.
              const base = slugFromName(emailLocalPart, member.name);
              const free = (candidate: string) =>
                options.store.handleAvailability(candidate, member.id).status === "ok";
              let claimed: string | null = null;
              if (free(base)) {
                claimed = options.store.claimHandle(member.id, base);
              } else {
                for (const candidate of suggestAlternatives(
                  base,
                  (candidate) => !free(candidate),
                  8,
                )) {
                  if (free(candidate)) {
                    claimed = options.store.claimHandle(member.id, candidate);
                    break;
                  }
                }
              }
              if (claimed) {
                debug.log("members.handle", "auto-claimed", { handle: claimed });
                // Same best-effort relay pin as PUT /v1/members/handle: a temporarily offline
                // relay never fails the durable claim.
                try {
                  Promise.resolve(options.pinPublicHandle?.(claimed, member.id)).catch(
                    (pinError: unknown) => {
                      debug.log("members.handle", "pin-failed", {
                        errorType:
                          pinError instanceof Error
                            ? pinError.name
                            : String(pinError),
                      });
                    },
                  );
                } catch {
                  /* pin is best-effort — the durable claim already succeeded */
                }
              }
            } catch (autoClaimError) {
              debug.log("members.handle", "auto-claim-failed", {
                errorType:
                  autoClaimError instanceof Error
                    ? autoClaimError.name
                    : String(autoClaimError),
              });
            }
          }
          const destination = currentSignupIsKcb
            ? kcbSuccess
            : options.store.handleForMember(member.id) === null
              ? success
              : new URL("/v1/members/home", callback.origin);
          const response = new Response(null, {
            status: 303,
            headers: {
              location: destination.toString(),
              "cache-control": "no-store",
            },
          });
          response.headers.append(
            "set-cookie",
            cookie(
              session.token,
              Math.max(
                0,
                Math.floor((Date.parse(session.expiresAt) - now()) / 1000),
              ),
            ),
          );
          response.headers.append("set-cookie", expiredStateCookie());
          try {
            synchronizeAppSlot(member.id);
          } catch {
            /* outbox retries on the next member read */
          }
          return withCors(request, response, webOrigin);
        } catch (error) {
          return callbackFailed(
            request,
            webOrigin,
            callbackFailureCode(phase, error),
          );
        }
      }
      // WEBCHAT-SESSION-HANDOFF: 회원 세션 쿠키는 api 원점에만 있고 bare
      // 핸들 원점으로는 따라가지 않는다. 진입은 여기서 일회용 토큰을 발급해
      // bare 원점 교환 URL 로 303 — bare 원점이 토큰을 호스트 전용 HttpOnly
      // 쿠키로 교환한 뒤 /app/chat/ 에 내려놓는다(http-server.ts 배선).
      if (path === "/v1/members/webchat-handoff") {
        if (request.method !== "GET")
          return json({ error: "method-not-allowed" }, 405);
        const sessionToken = sessionFromCookie(request);
        const member = sessionToken
          ? options.store.memberForSession(
              sessionToken,
              new Date(now()).toISOString(),
            )
          : null;
        if (!member || !sessionToken)
          return json({ error: "unauthorized" }, 401);
        let handoffUrl: string | undefined;
        try {
          const handle = options.store.handleForMember(member.id);
          if (handle && canEnterWebChat(member.id, handle, options.store.listMemberKeys(member.id).length > 0)) {
            handoffUrl = options.webChatHandoff?.issue({ handle, memberId: member.id });
          }
        } catch {
          return json({ error: "webchat-unavailable" }, 503);
        }
        if (!handoffUrl)
          return json({ error: "webchat-unavailable" }, 503);
        return withCors(
          request,
          new Response(null, {
            status: 303,
            headers: { Location: handoffUrl },
          }),
          webOrigin,
        );
      }
      if (path === PUBLIC_HANDLE_HOME) {
        if (request.method !== "GET") return json({ error: "method-not-allowed" }, 405);
        return publicHandleHome(options.store, url);
      }
      if (path === "/v1/members/home") {
        if (request.method !== "GET")
          return json({ error: "method-not-allowed" }, 405);
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member) return json({ error: "unauthorized" }, 401);
        const nonce = randomBytes(18).toString("base64url");
        const handle = options.store.handleForMember(member.id);
        const plan = options.store.memberPlanForMember(member.id);
        const html = renderMemberHomePage({
          name: member.name,
          email: member.email,
          publicId: handle ?? options.store.publicIdForMember(member.id) ?? "",
          referralUrl: handle ? memberInviteLink(webOrigin, handle) : "",
          membership: {
            label:
              plan?.plan === "free" ? "무료 멤버" : (plan?.plan ?? "무료 멤버"),
            note: "유료 멤버십은 2027년 2월 시작 예정입니다",
          },
          // MEMBER-HOME-AFTER-SIGNUP-DEADEND G1·G2·G4: connection/devices come from the member store's
          // active (unrevoked) member keys. No key yet = honest «연결 전»; only a failed lookup stays null.
          // 회원 홈 웹채팅 링크는 넘김 발급 라우트 /v1/members/webchat-handoff (members-api.ts 진입 라우트 →
          // 303 bare 핸들 원점 + 일회용 토큰 · WEBCHAT-SESSION-HANDOFF)를 가리킨다. 앱 슬롯 호스트
          // <app>--<handle> 는 공개 앱 서빙 면이지 웹채팅 진입이 아니다 (출처: OP #106824 · MK #106820 — 앱 슬롯 링크 클릭 401).
          // MEMBER-HOME-WEBCHAT-LINK-WRONG (OP 88490 안 A): the public slot address is <app>--<handle>, so a
          // member without a handle has no working chat host — the fallback slot URL (a 404 dead end,
          // MK #88484) must never leave this route, and the page offers the handle step instead.
          // MEMBER-HOME-WEBCHAT-SERVING-GATE (OP #91609 ①): the slot host is not served in production yet, so the home must not link to a 404 — default hides the link; the serving check hook reads the host's pinned-handle ledger (HANDLE-BARE-HOST-WEBCCHAT-PROXY wiring in http-server.ts).
          ...(() => {
            const homeUrl = new URL("/v1/members/home", request.url).toString();
            try {
              const keys = options.store.listMemberKeys(member.id);
              let webChatUrl: string | undefined;
              try {
                if (handle && canEnterWebChat(member.id, handle, keys.length > 0)) {
                  webChatUrl = new URL("/v1/members/webchat-handoff", request.url).toString();
                }
              } catch {
                webChatUrl = undefined;
              }
              return {
                connection: { linked: keys.length > 0, recheckUrl: homeUrl },
                devices: keys.map((key) => ({
                  name: key.name,
                  kind: "터미널 연결",
                  lastUsed: key.lastUsedAt ?? "아직 사용 안 함",
                })),
                ...(webChatUrl ? { webChatUrl } : {}),
              };
            } catch {
              return {
                connection: { linked: null, recheckUrl: homeUrl },
                devices: null,
              };
            }
          })(),
          // The handle address <handle>.elanous.app is shown as text only: the relay serves <app>--<user>
          // hosts, and the web /app redirects to «곧 열립니다», so neither is a button target.
          myElanous: { handleAddress: handle ? personalSpaceHost(handle) : null },
          // MEMBER-CONNECT-APPROVE-HOME: only requests this member already opened while signed in.
          connectRequests: (() => {
            try {
              return connectEntry.pendingForMember(member.id);
            } catch {
              return null;
            }
          })(),
          siteUrl: new URL("/", webOrigin).toString(),
          // The site hosts the signup handle form and is the allowed origin for PUT /handle.
          handleStepUrl: new URL("/members/", webOrigin).toString(),
          // MEMBER-APP-ADDRESS-NO-INVITE-1213 (대표 12-13): every signed-up member may open an app address —
          // an event/invite code no longer gates it (it only marks the signup's source and its benefit).
          appName: (() => {
            try {
              return {
                slug:
                  options.store.appSlotForMember(member.id)?.appSlug ?? null,
              };
            } catch {
              return { slug: null, unknown: true as const };
            }
          })(),
          orgs: (() => {
            try {
              return options.store.listOrgsForMember(member.id);
            } catch {
              return [];
            }
          })(),
          nonce,
        });
        return new Response(html, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
            "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          },
        });
      }
      if (path === MEMBER_ORG_CODE_PATH) {
        if (request.method !== "POST" && request.method !== "GET")
          return withCors(request, json({ error: "method-not-allowed" }, 405), webOrigin);
        const at = new Date(now()).toISOString();
        const token = sessionFromCookie(request);
        const connectOwner = orgConnectBearer ? connectSessionOwner(orgConnectBearer, null) : undefined;
        const memberId = orgConnectBearer
          ? (connectOwner === undefined
              ? options.resolveVerifiedMemberOwner?.(orgConnectBearer, options.store)
              : connectOwner)?.memberId
          : token && options.store.memberForSession(token, at)?.id;
        if (!memberId)
          return withCors(request, json({ error: "unauthorized" }, 401), webOrigin);
        if (request.method === "GET") {
          const memberships = options.store.listOrgsForMember(memberId).map(
            ({ orgId, slug, displayName, role }) => ({ orgId, slug, displayName, role }),
          );
          return withCors(request, json({ memberId, memberships }), webOrigin);
        }
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        const payload = body as Record<string, unknown>;
        if (
          Object.keys(payload).some(
            (key) => !["code", "consentAdminVisibility"].includes(key),
          ) ||
          typeof payload.code !== "string" ||
          !payload.code.trim() ||
          payload.code.trim().length > 80
        )
          return withCors(
            request,
            json({ error: "invalid-org-code" }, 400),
            webOrigin,
          );
        if (payload.consentAdminVisibility !== true)
          return withCors(
            request,
            json({ error: "consent-required" }, 400),
            webOrigin,
          );
        const redeemed = options.store.redeemOrgSignupCode(
          memberId,
          payload.code,
          at,
        );
        if (redeemed.outcome === "member-not-found")
          return withCors(request, json({ error: "unauthorized" }, 401), webOrigin);
        if (redeemed.outcome === "invalid")
          return withCors(
            request,
            json({ error: "invalid-org-code" }, 400),
            webOrigin,
          );
        if (redeemed.outcome === "inactive")
          return withCors(
            request,
            json({ error: "org-code-inactive" }, 400),
            webOrigin,
          );
        if (redeemed.outcome === "exhausted")
          return withCors(
            request,
            json({ error: "org-code-exhausted" }, 400),
            webOrigin,
          );
        if (
          redeemed.outcome === "joined" ||
          redeemed.outcome === "already-member"
        ) {
          return withCors(
            request,
            json({
              ok: true,
              outcome: redeemed.outcome,
              membership: orgConnectBearer
                ? { orgId: redeemed.membership.orgId, memberId }
                : redeemed.membership,
            }),
            webOrigin,
          );
        }
        return withCors(
          request,
          json({ error: "invalid-org-code" }, 400),
          webOrigin,
        );
      }
      if (path === "/v1/members/validate-code") {
        if (request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        const input = body as Record<string, unknown>;
        if (
          Object.keys(input).some((key) => !["code", "kind"].includes(key)) ||
          typeof input.code !== "string" ||
          input.code.length > 80 ||
          (input.kind !== undefined &&
            input.kind !== "member" &&
            input.kind !== "referral" &&
            input.kind !== "event" &&
            input.kind !== "org")
        )
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        if (input.kind === "member") {
          const memberId = options.store.memberForHandle(input.code);
          if (memberId)
            return withCors(
              request,
              json({ valid: true, kind: "member" }),
              webOrigin,
            );
          return withCors(
            request,
            json({ valid: false, reason: "invalid" }),
            webOrigin,
          );
        }
        if (input.kind === undefined) {
          const checkedAt = new Date(now()).toISOString();
          const event = options.store.validateCode(
            input.code,
            "event",
            checkedAt,
          );
          if (event.valid || event.reason !== "invalid")
            return withCors(request, json(event), webOrigin);
          const org = options.store.validateCode(
            input.code,
            "org",
            checkedAt,
          );
          if (org.valid || org.reason !== "invalid")
            return withCors(request, json(org), webOrigin);
          const referral = options.store.validateCode(
            input.code,
            "referral",
            checkedAt,
          );
          if (referral.valid)
            return withCors(request, json(referral), webOrigin);
          if (options.store.memberForHandle(input.code))
            return withCors(
              request,
              json({ valid: true, kind: "member" }),
              webOrigin,
            );
          return withCors(
            request,
            json({ valid: false, reason: "invalid" }),
            webOrigin,
          );
        }
        return withCors(
          request,
          json(
            options.store.validateCode(
              input.code,
              input.kind as "referral" | "event" | "org" | undefined,
              new Date(now()).toISOString(),
            ),
          ),
          webOrigin,
        );
      }
      if (path === "/v1/members/try") {
        if (request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const session = sessionFromCookie(request);
        const member = session
          ? options.store.memberForSession(
              session,
              new Date(now()).toISOString(),
            )
          : null;
        if (!member || member.eventCode?.toUpperCase() !== KCB_EVENT_CODE)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        const input = body as Record<string, unknown>;
        const exampleId = input.exampleId;
        const message = input.input;
        if (
          Object.keys(input).length !== 2 ||
          !KCB_TRY_EXAMPLES.some((example) => example.id === exampleId) ||
          typeof message !== "string" ||
          !message.trim() ||
          message.length > KCB_TRY_MAX_INPUT_CHARS
        )
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        if (!options.runTryExample)
          return withCors(
            request,
            json({ error: "try-unavailable" }, 503),
            webOrigin,
          );
        const reservationId = options.store.reserveEventTry(
          member.id,
          KCB_EVENT_CODE,
          KCB_TRY_MAX_ATTEMPTS,
          new Date(now()).toISOString(),
        );
        if (!reservationId)
          return withCors(
            request,
            json({ error: "try-limit-reached" }, 429),
            webOrigin,
          );
        try {
          const result = await runKcbTryWithinDeadline(
            (signal) =>
              options.runTryExample!(
                exampleId as KcbTryExampleId,
                message.trim(),
                signal,
              ),
            30_000,
            request.signal,
          );
          if (!result.trim()) throw new Error("empty result");
          if (
            !options.store.completeEventTry(
              reservationId,
              new Date(now()).toISOString(),
            )
          )
            throw new Error("try reservation expired");
          return withCors(
            request,
            json({ exampleId, result: result.slice(0, 2_000) }),
            webOrigin,
          );
        } catch {
          try {
            options.store.releaseEventTry(reservationId);
          } catch {
            /* failed attempts should not mask the safe response */
          }
          return withCors(
            request,
            json({ error: "try-unavailable" }, 503),
            webOrigin,
          );
        }
      }
      if (path === "/v1/members/owner") {
        if (request.method !== "GET")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const bearer = /^Bearer\s+(.+)$/i
          .exec(request.headers.get("authorization") ?? "")?.[1]
          ?.trim();
        const appSlug = url.searchParams.get("appSlug");
        const memberSession = sessionFromCookie(request);
        const member = memberSession
          ? options.store.memberForSession(
              memberSession,
              new Date(now()).toISOString(),
            )
          : null;
        const webSlots =
          appSlug && member
            ? (options.store.appSlotsForMember?.(member.id) ??
              (() => {
                const slot = options.store.appSlotForMember(member.id);
                return slot ? [slot] : [];
              })())
            : [];
        // MEMBER-CONNECT-NO-MOUNT: a store-issued connect session proves the member and their own slot.
        const connect =
          !member && bearer?.startsWith("aps_")
            ? connectSessionOwner(bearer, appSlug)
            : undefined;
        const owner =
          connect !== undefined
            ? connect
            : appSlug
              ? member
                ? webSlots.some((slot) => slot.appSlug === appSlug)
                  ? { memberId: member.id }
                  : null
                : options.resolveVerifiedOwner?.(
                    appSlug,
                    bearer ?? request.headers.get("cookie") ?? "",
                    options.store,
                  )
              : bearer?.startsWith("aps_")
                ? options.resolveVerifiedMemberOwner?.(bearer, options.store)
                : member
                  ? { memberId: member.id }
                  : null;
        return withCors(
          request,
          owner ? json(owner) : json({ error: "unauthorized" }, 401),
          webOrigin,
        );
      }
      if (path === "/v1/members/newsletter-preference/count") {
        if (request.method !== "GET")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const expected = await options.getNewsletterCountToken?.();
        if (!expected)
          return withCors(
            request,
            json({ error: "unavailable" }, 503),
            webOrigin,
          );
        const bearer =
          /^Bearer\s+(.+)$/i
            .exec(request.headers.get("authorization") ?? "")?.[1]
            ?.trim() ?? "";
        if (!bearer || !equalToken(bearer, expected))
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        return withCors(
          request,
          json({ optedInCount: options.store.newsletterOptInCount() }),
          webOrigin,
        );
      }
      if (path === "/v1/members/newsletter-preference") {
        if (request.method !== "GET" && request.method !== "PUT")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const session = sessionFromCookie(request);
        const member = session
          ? options.store.memberForSession(
              session,
              new Date(now()).toISOString(),
            )
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        if (request.method === "GET")
          return withCors(
            request,
            json({ preference: options.store.newsletterPreference(member.id) }),
            webOrigin,
          );
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        const preference = newsletterPreferenceInput(body);
        if (!preference)
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        return withCors(
          request,
          json({
            preference: options.store.setNewsletterPreference(
              member.id,
              preference,
              new Date(now()).toISOString(),
            ),
          }),
          webOrigin,
        );
      }
      if (path === "/v1/members" && request.method === "POST") {
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        const intent = signupIntent(body);
        if (!intent)
          return withCors(
            request,
            json({ error: "invalid-signup" }, 400),
            webOrigin,
          );
        if (
          intent.appRedirectUri &&
          !appAuthRedirectUris.has(intent.appRedirectUri)
        )
          return withCors(
            request,
            json({ error: "invalid-app-redirect" }, 400),
            webOrigin,
          );
        if (
          intent.appRedirectUri &&
          (!options.issueOwnerSession || !options.store.createAppAuthCode)
        )
          return withCors(
            request,
            json({ error: "app-session-unavailable" }, 503),
            webOrigin,
          );
        if (
          intent.referralCode &&
          !options.store.validateCode(
            intent.referralCode,
            "referral",
            new Date(now()).toISOString(),
          ).valid
        )
          return withCors(
            request,
            json({ error: "invalid-referral-code" }, 400),
            webOrigin,
          );
        if (
          intent.referrerMemberId &&
          !options.store.memberForHandle(intent.referrerMemberId)
        )
          return withCors(
            request,
            json({ error: "invalid-member-id" }, 400),
            webOrigin,
          );
        if (
          intent.legacyPublicId &&
          !options.store.memberForPublicId(intent.legacyPublicId)
        )
          return withCors(
            request,
            json({ error: "invalid-legacy-member-id" }, 400),
            webOrigin,
          );
        if (
          intent.eventCode &&
          !options.store.validateCode(
            intent.eventCode,
            "event",
            new Date(now()).toISOString(),
          ).valid &&
          !options.store.validateCode(
            intent.eventCode,
            "org",
            new Date(now()).toISOString(),
          ).valid
        )
          return withCors(
            request,
            json({ error: "invalid-event-code" }, 400),
            webOrigin,
          );
        if (
          intent.orgCode &&
          !options.store.validateCode(
            intent.orgCode,
            "org",
            new Date(now()).toISOString(),
          ).valid
        )
          return withCors(
            request,
            json({ error: "invalid-org-code" }, 400),
            webOrigin,
          );
        try {
          const started = await options.google.start(
            intent,
            normalizeMemberSignupNetworkKey(networkKey),
          );
          const response = json(
            { authorizationUrl: started.authorizationUrl },
            201,
          );
          response.headers.append(
            "set-cookie",
            stateCookie(started.cookieValue, started.maxAgeSeconds),
          );
          return withCors(request, response, webOrigin);
        } catch (error) {
          if (error instanceof GoogleSignupRateLimitedError)
            return withCors(
              request,
              json({ error: "rate-limited" }, 429),
              webOrigin,
            );
          return withCors(
            request,
            json({ error: "signup-unavailable" }, 503),
            webOrigin,
          );
        }
      }
      if (path === "/v1/members" && request.method === "GET") {
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        const slot = synchronizeAppSlot(member.id);
        const handle = options.store.handleForMember(member.id);
        const referralCount = options.store.referralsForMember(
          member.id,
        ).length;
        const {
          invitedBy,
          referralCode: _legacyReferralCode,
          ...ownProfile
        } = member;
        const publicMember = {
          ...ownProfile,
          publicId: options.store.publicIdForMember(member.id),
          handle,
          canClaimHandle: handle === null,
          canClaimReservedJoosung:
            handle === null && options.store.canClaimReservedJoosung(member.id),
          membership:
            options.store.memberPlanForMember(member.id)?.plan ?? "free",
          invited: invitedBy !== null,
          referralCount,
        };
        return withCors(
          request,
          json({
            member: publicMember,
            inviteLink: handle ? memberInviteLink(webOrigin, handle) : null,
            referralCount,
            ...(slot ? { appSlot: publicSlot(slot) } : {}),
          }),
          webOrigin,
        );
      }
      if (path === "/v1/members/handle") {
        // MEMBER-JOURNEY-FRICTIONLESS S3: the «내 주소» confirmation step lives on the
        // member server (the canonical home's origin) — a signed-in member without a
        // handle confirms here (GET HTML); a member with a handle is sent straight home.
        // The static site /members/ step is no longer the destination.
        if (request.method === "GET") {
          const token = sessionFromCookie(request);
          const member = token
            ? options.store.memberForSession(token, new Date(now()).toISOString())
            : null;
          if (!member) return json({ error: "unauthorized" }, 401);
          if (options.store.handleForMember(member.id))
            return new Response(null, {
              status: 302,
              headers: {
                location: new URL("/v1/members/home", request.url).toString(),
              },
            });
          const nonce = randomBytes(18).toString("base64url");
          const emailLocalPart = member.email.split("@")[0] ?? "";
          const page = renderMemberHandlePage({
            name: member.name,
            suggestedHandle: slugFromName(member.name, emailLocalPart),
            homeUrl: new URL("/v1/members/home", request.url).toString(),
            nonce,
          });
          return new Response(page, {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
              "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
            },
          });
        }
        if (request.method !== "PUT")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        const memberCookies = (request.headers.get("cookie") ?? "")
          .split(";")
          .filter(
            (part) => part.trim().split("=", 1)[0]?.trim() === MEMBER_COOKIE,
          );
        if (memberCookies.length > 1)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        const authorization = request.headers.get("authorization");
        const bearer = /^Bearer\s+(aps_[A-Za-z0-9_-]+)$/i.exec(
          authorization ?? "",
        )?.[1];
        // MEMBER-CONNECT-NO-MOUNT: a store-issued connect `aps_` (unmounted slot exchange) names its owner first;
        // a found-but-mismatched session (null) is refused, never re-read as a mounted app key.
        const connectOwner = bearer ? connectSessionOwner(bearer, null) : undefined;
        const appOwner = bearer
          ? connectOwner === undefined
            ? options.resolveVerifiedMemberOwner?.(bearer, options.store)
            : connectOwner
          : null;
        const memberId = request.headers.has("authorization")
          ? appOwner &&
            (memberCookies.length === 0 || member?.id === appOwner.memberId)
            ? appOwner.memberId
            : null
          : member?.id;
        if (!memberId)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        // MEMBER-HANDLE-OWNER-UNLOCK: the only optional field is `ownerUnlockCode` (a non-empty string, never stored or echoed).
        const bodyKeys =
          body && typeof body === "object" && !Array.isArray(body)
            ? Object.keys(body)
            : [];
        const ownerUnlockCode = (body as { ownerUnlockCode?: unknown } | null)
          ?.ownerUnlockCode;
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          !bodyKeys.includes("handle") ||
          bodyKeys.some((key) => key !== "handle" && key !== "ownerUnlockCode") ||
          typeof (body as { handle?: unknown }).handle !== "string" ||
          (bodyKeys.includes("ownerUnlockCode") &&
            (typeof ownerUnlockCode !== "string" ||
              ownerUnlockCode.length === 0 ||
              ownerUnlockCode.length > OWNER_UNLOCK_CODE_MAX_CHARS))
        ) {
          return withCors(
            request,
            json({ error: "invalid-member-id" }, 400),
            webOrigin,
          );
        }
        try {
          if (!options.store.activeForAuth(memberId))
            return withCors(
              request,
              json({ error: "unauthorized" }, 401),
              webOrigin,
            );
          const requested = (body as { handle: string }).handle;
          // Public handle must also be a safe relay DNS user label.
          if (!/^[a-z][a-z0-9]{2,19}$/.test(requested))
            throw new Error("invalid member ID");
          if (
            (requested === "joosung" || typeof ownerUnlockCode === "string") &&
            (authorization || member?.id !== memberId)
          ) {
            return withCors(
              request,
              json({ error: "member-id-reserved" }, 403),
              webOrigin,
            );
          }
          // MEMBER-HANDLE-OWNER-UNLOCK (대표 11-26): rate limit first (no secret read over the limit), then the unlockable set
          // («admin» never), then the owner pin, then the code. Every refusal answers the same 403 so a non-owner learns nothing
          // about the code; the audit row keeps the precise outcome (never the code).
          let ownerUnlockAttemptId: string | null = null;
          let ownerUnlocked = false;
          if (typeof ownerUnlockCode === "string") {
            const at = new Date(now()).toISOString();
            const windowStartsAt = new Date(
              now() - OWNER_UNLOCK_ATTEMPT_WINDOW_MS,
            ).toISOString();
            ownerUnlockAttemptId = options.store.beginOwnerUnlockAttempt(
              memberId,
              requested,
              at,
              windowStartsAt,
              OWNER_UNLOCK_ATTEMPT_LIMIT,
            );
            if (ownerUnlockAttemptId === null) {
              debug.log("members.handle", "owner-unlock", { outcome: "rate-limited" }, { level: "warn" });
              return withCors(
                request,
                json({ error: "rate-limited" }, 429),
                webOrigin,
              );
            }
            const refusal: OwnerUnlockOutcome | null = !OWNER_UNLOCKABLE_HANDLES.has(requested)
              ? "not-unlockable"
              : !options.store.isReservedHandleOwner(memberId)
                ? "not-owner"
                : (() => {
                    const verdict = checkOwnerUnlockCode(ownerUnlockCode, ownerUnlockEnv);
                    return verdict === "match"
                      ? null
                      : verdict === "unavailable"
                        ? "unavailable"
                        : "bad-code";
                  })();
            if (refusal) {
              options.store.finishOwnerUnlockAttempt(ownerUnlockAttemptId, refusal);
              debug.log("members.handle", "owner-unlock", { outcome: refusal }, { level: "warn" });
              return withCors(
                request,
                json({ error: "member-id-reserved" }, 403),
                webOrigin,
              );
            }
            ownerUnlocked = true;
          }
          const slot = options.store.appSlotForMember(memberId);
          const canonicalSlug = options.store.publicUserSlugForMember(memberId);
          const previousUrl = slot && canonicalSlug !== requested ? options.publicAppUrl?.(slot) : null;
          let previousUserSlug: string | undefined;
          if (previousUrl && slot) {
            try {
              const publicHost = new URL(previousUrl).hostname;
              const prefix = slot.appSlug + "--";
              if (
                publicHost.startsWith(prefix) &&
                publicHost.endsWith(".elanous.app")
              )
                previousUserSlug = publicHost.slice(
                  prefix.length,
                  -".elanous.app".length,
                );
            } catch {
              /* absent legacy URL needs no migration */
            }
          }
          let handle: string;
          try {
            handle = options.store.claimHandle(
              memberId,
              requested,
              previousUserSlug,
              ownerUnlocked ? { ownerUnlocked: true } : undefined,
            );
          } catch (claimError) {
            if (ownerUnlockAttemptId)
              options.store.finishOwnerUnlockAttempt(ownerUnlockAttemptId, "claim-failed");
            throw claimError;
          }
          if (ownerUnlockAttemptId) {
            options.store.finishOwnerUnlockAttempt(ownerUnlockAttemptId, "claimed");
            debug.log("members.handle", "owner-unlock", { outcome: "claimed" });
          }
          // The claim is durable in the member store; the relay pin is best-effort
          // so a temporarily offline relay never fails the claim itself.
          try {
            // A connector can fail asynchronously as well as synchronously. Observe
            // the rejection without delaying the durable handle claim.
            Promise.resolve(options.pinPublicHandle?.(handle, memberId)).catch((pinError: unknown) => {
              debug.log("members.handle", "pin-failed", {
                errorType: pinError instanceof Error ? pinError.name : String(pinError),
              });
            });
          } catch (pinError) {
            debug.log("members.handle", "pin-failed", {
              errorType:
                pinError instanceof Error ? pinError.name : String(pinError),
            });
          }
          debug.log("members.handle", "claimed", {
            authSource: appOwner ? "app-session" : "web-session",
            hasAppSlot: Boolean(slot),
            migratedLegacy: Boolean(
              previousUserSlug && previousUserSlug !== handle,
            ),
            relayPinAvailable: Boolean(options.pinPublicHandle),
          });
          return withCors(
            request,
            json({
              handle,
              inviteLink: memberInviteLink(webOrigin, handle),
              ...(slot ? { appSlot: publicSlot(slot) } : {}),
            }),
            webOrigin,
          );
        } catch (error) {
          const reason = error instanceof Error ? error.message : "";
          if (reason === "member is not active for handle change")
            return withCors(
              request,
              json({ error: "unauthorized" }, 401),
              webOrigin,
            );
          if (reason.startsWith("member ID cannot be changed; available at "))
            return withCors(request, json({ error: "member-id-locked", availableAt: reason.slice("member ID cannot be changed; available at ".length) }, 409), webOrigin);
          if (reason === "reserved member ID")
            return withCors(
              request,
              json({ error: "member-id-reserved" }, 403),
              webOrigin,
            );
          if (
            reason !== "invalid member ID" &&
            reason !== "member ID already taken" &&
            reason !== "member ID cannot be changed"
          )
            return withCors(
              request,
              json({ error: "member-state-unavailable" }, 503),
              webOrigin,
            );
          return withCors(
            request,
            json(
              {
                error:
                  reason === "member ID already taken"
                    ? "member-id-taken"
                    : reason === "member ID cannot be changed"
                      ? "member-id-locked"
                      : "invalid-member-id",
              },
              reason === "member ID already taken" ||
                reason === "member ID cannot be changed"
                ? 409
                : 400,
            ),
            webOrigin,
          );
        }
      }
      if (path === "/v1/members/referral-code") {
        if (request.method !== "POST" && request.method !== "DELETE")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        if (request.method === "DELETE") {
          options.store.revokeReferralCode(
            member.id,
            new Date(now()).toISOString(),
          );
          return withCors(request, json({ inviteLink: null }), webOrigin);
        }
        const code = options.store.rotateReferralCode(
          member.id,
          new Date(now()).toISOString(),
        );
        return withCors(
          request,
          json({ inviteLink: legacyMemberInviteLink(webOrigin, code) }, 201),
          webOrigin,
        );
      }
      if (path === "/v1/members/app-slot") {
        if (request.method !== "GET" && request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        if (request.method === "GET") {
          const slot = synchronizeAppSlot(member.id);
          return withCors(
            request,
            slot
              ? json({ appSlot: publicSlot(slot) })
              : json({ error: "app-slot-not-found" }, 404),
            webOrigin,
          );
        }
        // The body is optional: no body = the legacy hash name; `{ appSlug }` = the name the member chose.
        let requested: string | undefined;
        try {
          const body = await readOptionalJson(request);
          if (body !== undefined) {
            if (
              !body ||
              typeof body !== "object" ||
              Array.isArray(body) ||
              Object.keys(body).length !== 1 ||
              typeof (body as { appSlug?: unknown }).appSlug !== "string"
            ) {
              return withCors(
                request,
                json({ error: "invalid-request" }, 400),
                webOrigin,
              );
            }
            requested = (body as { appSlug: string }).appSlug;
          }
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        const created = options.store.createAppSlotForMember(
          member.id,
          new Date(now()).toISOString(),
          requested === undefined ? {} : { appSlug: requested },
        );
        if (created.outcome === "already-exists")
          return withCors(
            request,
            json({ error: "app-slot-already-exists" }, 409),
            webOrigin,
          );
        if (created.outcome === "slot-limit-reached")
          return withCors(
            request,
            json(
              { error: "app-slot-limit-reached", limit: created.limit },
              409,
            ),
            webOrigin,
          );
        if (created.outcome === "slug-invalid")
          return withCors(
            request,
            json({ error: "invalid-app-slug", reason: created.reason }, 400),
            webOrigin,
          );
        if (created.outcome === "slug-taken")
          return withCors(
            request,
            json({ error: "app-slug-taken" }, 409),
            webOrigin,
          );
        if (created.outcome !== "created")
          return withCors(
            request,
            json({ error: "member-not-found" }, 404),
            webOrigin,
          );
        ensureAppSlotLifecycle(created.slot);
        return withCors(
          request,
          json({ appSlot: publicSlot(created.slot) }, 201),
          webOrigin,
        );
      }
      if (path === "/v1/members/handle/check") {
        if (request.method !== "GET")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        // Read-only and idempotent. Without ?handle= the answer is about the recommendation built from the caller's own name; with it,
        // about that one candidate. Nothing about any other member is returned: only the status of the label and labels derived from it.
        const asked = url.searchParams.getAll("handle");
        if (asked.length > 1)
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        const recommended = slugFromName(
          member.name,
          member.email.split("@")[0],
        );
        const candidate = asked.length === 1 ? asked[0]! : recommended;
        const result = options.store.handleAvailability(candidate, member.id);
        // The suggestion is only ever a usable handle: when the recommendation itself is taken, reserved or invalid
        // it moves to the first free alternative from the same result, or is absent when there is none. A ?handle=
        // question never carries a suggestion — it is only about the one candidate that was asked about.
        const usableSuggestion =
          asked.length === 0
            ? (result.status === "ok" ? recommended : (result.alternatives[0] ?? null))
            : null;
        return withCors(
          request,
          json({
            handle: candidate,
            status: result.status,
            alternatives: result.alternatives,
            suggestion: usableSuggestion,
          }),
          webOrigin,
        );
      }
      if (path === "/v1/members/app-slot/name-check") {
        if (request.method !== "GET")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        // Only a signed-in member can ask (the answer lets nobody list names), and only about one name at a time.
        const result = options.store.appSlugAvailability(
          url.searchParams.get("name") ?? "",
          member.id,
        );
        return withCors(
          request,
          json(
            result.available
              ? { available: true, appSlug: result.slug }
              : { available: false, reason: result.reason },
          ),
          webOrigin,
        );
      }
      if (path === "/v1/members/app-slot/name") {
        if (request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const token = sessionFromCookie(request);
        const member = token
          ? options.store.memberForSession(token, new Date(now()).toISOString())
          : null;
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).length !== 1 ||
          typeof (body as { appSlug?: unknown }).appSlug !== "string"
        ) {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        const current = options.store.appSlotForMember(member.id);
        if (!current)
          return withCors(
            request,
            json({ error: "app-slot-not-found" }, 404),
            webOrigin,
          );
        // A name can change only while the app has never been used: its address may already be known to others once it has.
        // Without a ledger that can say so, the answer is no (fail closed), not «probably fine».
        const lifecycle = appLifecycleStore();
        if (!lifecycle?.events)
          return withCors(
            request,
            json({ error: "rename-unavailable" }, 503),
            webOrigin,
          );
        let used: boolean;
        try {
          used = lifecycle
            .events(current.appId)
            .some((event) => event.action !== "created");
        } catch {
          return withCors(
            request,
            json({ error: "rename-unavailable" }, 503),
            webOrigin,
          );
        }
        if (used)
          return withCors(
            request,
            json({ error: "app-slug-locked" }, 409),
            webOrigin,
          );
        const renamed = options.store.renameAppSlotForMember(
          member.id,
          (body as { appSlug: string }).appSlug,
          new Date(now()).toISOString(),
        );
        if (renamed.outcome === "slug-invalid")
          return withCors(
            request,
            json({ error: "invalid-app-slug", reason: renamed.reason }, 400),
            webOrigin,
          );
        if (renamed.outcome === "slug-taken")
          return withCors(
            request,
            json({ error: "app-slug-taken" }, 409),
            webOrigin,
          );
        if (renamed.outcome === "rename-limit")
          return withCors(
            request,
            json({ error: "app-slug-rename-limit" }, 409),
            webOrigin,
          );
        if (renamed.outcome === "app-slot-not-found")
          return withCors(
            request,
            json({ error: "app-slot-not-found" }, 404),
            webOrigin,
          );
        if (renamed.outcome !== "renamed" && renamed.outcome !== "unchanged")
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        synchronizeAppSlot(member.id);
        debug.log("members.app-slug", renamed.outcome, {
          renamed: renamed.outcome === "renamed",
        });
        return withCors(
          request,
          json({
            appSlot: publicSlot(renamed.slot),
            ...(renamed.outcome === "renamed"
              ? { previousAppSlug: renamed.previousAppSlug }
              : {}),
          }),
          webOrigin,
        );
      }
      if (path === "/v1/members/app-slot/session") {
        if (request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        if (!options.verifyMobileGoogleIdToken || !options.issueOwnerSession) {
          return withCors(
            request,
            json({ error: "mobile-session-unavailable" }, 503),
            webOrigin,
          );
        }
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        const input = body as Record<string, unknown>;
        if (
          Object.keys(input).length !== 1 ||
          typeof input.googleIdToken !== "string" ||
          !input.googleIdToken.trim() ||
          input.googleIdToken.length > 8_192
        ) {
          return withCors(
            request,
            json({ error: "invalid-request" }, 400),
            webOrigin,
          );
        }
        let sub: string | null;
        try {
          sub = await options.verifyMobileGoogleIdToken(input.googleIdToken);
        } catch (error) {
          const status =
            error instanceof GoogleMobileVerificationUnavailableError
              ? 503
              : 401;
          return withCors(
            request,
            json(
              {
                error:
                  status === 503
                    ? "google-verification-unavailable"
                    : "unauthorized",
              },
              status,
            ),
            webOrigin,
          );
        }
        if (!sub)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        const member = options.store.memberForGoogleSub(sub);
        if (!member)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        try {
          if (!options.store.activeForAuth(member.id))
            return withCors(
              request,
              json({ error: "unauthorized" }, 401),
              webOrigin,
            );
        } catch {
          return withCors(
            request,
            json({ error: "member-state-unavailable" }, 503),
            webOrigin,
          );
        }
        try {
          options.store.ensureNativeAppSlotForMember(
            member.id,
            new Date(now()).toISOString(),
          );
        } catch {
          return withCors(
            request,
            json({ error: "app-slot-unavailable" }, 503),
            webOrigin,
          );
        }
        try {
          const issued = options.store.withActiveForAuth(member.id, () => {
            const slot = synchronizeAppSlot(member.id);
            return slot
              ? {
                  slot,
                  session: options.issueOwnerSession!(slot.appSlug, member.id),
                }
              : null;
          });
          if (!issued.active)
            return withCors(
              request,
              json({ error: "unauthorized" }, 401),
              webOrigin,
            );
          if (!issued.value)
            return withCors(
              request,
              json({ error: "app-slot-not-found" }, 404),
              webOrigin,
            );
          const { slot, session } = issued.value;
          return withCors(
            request,
            json({
              appId: slot.appId,
              sessionToken: session.sessionToken,
              tokenType: "Bearer",
              expiresAt: session.expiresAt,
              publicId: options.store.handleForMember(member.id),
            }),
            webOrigin,
          );
        } catch {
          return withCors(
            request,
            json({ error: "app-session-unavailable" }, 503),
            webOrigin,
          );
        }
      }
      if (path === APP_SLOT_EXCHANGE_PATH) {
        const exchangeResponse = (
          stage: string,
          status: number,
          body: Record<string, unknown>,
        ): Response => {
          // Only a fixed stage and status reach the trace; never record the one-time code or member identity.
          debug.log(
            "nexus.member-app-slot",
            "exchange",
            { stage, status },
            { level: status < 400 ? "info" : "warn" },
          );
          return withCors(request, json(body, status), webOrigin);
        };
        if (request.method !== "POST")
          return exchangeResponse("method-refused", 405, {
            error: "method-not-allowed",
          });
        if (
          (!options.issueOwnerSession &&
            !options.store.issueMemberConnectSession) ||
          !options.store.consumeAppAuthCode
        )
          return exchangeResponse("issuer-unavailable", 503, {
            error: "app-session-unavailable",
          });
        let body: unknown;
        try {
          body = await readJson(request);
        } catch {
          return exchangeResponse("body-invalid", 400, {
            error: "invalid-request",
          });
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          return exchangeResponse("body-invalid", 400, {
            error: "invalid-request",
          });
        const input = body as Record<string, unknown>;
        if (
          Object.keys(input).length !== 3 ||
          typeof input.code !== "string" ||
          typeof input.state !== "string" ||
          typeof input.codeVerifier !== "string" ||
          input.code.length > 128 ||
          input.state.length > 128 ||
          input.codeVerifier.length > 128
        ) {
          return exchangeResponse("body-invalid", 400, {
            error: "invalid-request",
          });
        }
        let exchanged: ReturnType<
          NonNullable<MemberStore["consumeAppAuthCode"]>
        >;
        try {
          exchanged = options.store.consumeAppAuthCode!(
            input.code,
            input.state,
            input.codeVerifier,
            new Date(now()).toISOString(),
          );
        } catch {
          return exchangeResponse("code-store-failed", 503, {
            error: "app-session-unavailable",
          });
        }
        if (!exchanged)
          return exchangeResponse("code-invalid-or-expired", 401, {
            error: "invalid-or-expired-app-auth-code",
          });
        let slot: ReturnType<MemberStore["appSlotForMember"]>;
        try {
          slot =
            options.store.appSlotById?.(exchanged.memberId, exchanged.appId) ??
            options.store.appSlotForMember(exchanged.memberId);
        } catch {
          return exchangeResponse("slot-lookup-failed", 503, {
            error: "app-session-unavailable",
          });
        }
        if (
          !slot ||
          slot.appId !== exchanged.appId ||
          (slot.memberId !== undefined && slot.memberId !== exchanged.memberId)
        )
          return exchangeResponse("slot-missing", 404, {
            error: "app-slot-not-found",
          });
        try {
          // MEMBER-CONNECT-NO-MOUNT (OP 11-26 15:42): a slot whose app was never built is not mounted on
          // the members host, so the app issuer throws. The session then comes from the member and their own
          // slot (store-issued, same aps_ shape and life); a mounted app keeps the app owner session.
          const fromApp =
            options.issueOwnerSession !== undefined &&
            (options.appMounted?.(slot.appSlug) ?? true);
          if (!fromApp && !options.store.issueMemberConnectSession)
            return exchangeResponse("issuer-unavailable", 503, {
              error: "app-session-unavailable",
            });
          // The store issuer re-checks deletion state inside its own transaction (a throw lands in the 503 below).
          const issued = fromApp
            ? options.store.withActiveForAuth(exchanged.memberId, () =>
                options.issueOwnerSession!(slot.appSlug, exchanged.memberId),
              )
            : options.store.activeForAuth(exchanged.memberId)
              ? {
                  active: true as const,
                  value: options.store.issueMemberConnectSession!(
                    exchanged.memberId,
                    slot.appId,
                    new Date(now()).toISOString(),
                  ),
                }
              : { active: false as const };
          if (!issued.active)
            return exchangeResponse("member-inactive", 401, {
              error: "unauthorized",
            });
          const session = issued.value;
          return exchangeResponse(fromApp ? "session-issued" : "member-session-issued", 200, {
            appId: slot.appId,
            sessionToken: session.sessionToken,
            tokenType: "Bearer",
            expiresAt: session.expiresAt,
            publicId: options.store.handleForMember(exchanged.memberId),
            appSlot: publicSlot(slot),
          });
        } catch {
          return exchangeResponse("session-issuer-failed", 503, {
            error: "app-session-unavailable",
          });
        }
      }
      if (path === "/v1/members/logout") {
        if (request.method !== "POST")
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        if (origin !== webOrigin && origin !== callback.origin)
          return json({ error: "origin-not-allowed" }, 403);
        const token = sessionFromCookie(request);
        const at = new Date(now()).toISOString();
        const member = token ? options.store.memberForSession(token, at) : null;
        if (!member || !token || !options.store.revokeSession?.(token, at)) {
          const denied = json({ error: "unauthorized" }, 401);
          denied.headers.append("set-cookie", expiredCookie());
          return withCors(request, denied, webOrigin);
        }
        options.webChatHandoff?.revokeDerivedForMember(member.id);
        const response = json({ loggedOut: true }, 200);
        response.headers.append("set-cookie", expiredCookie());
        return withCors(request, response, webOrigin);
      }
      if (path === "/v1/members" && request.method === "DELETE") {
        if (origin !== webOrigin)
          return json({ error: "origin-not-allowed" }, 403);
      const token = sessionFromCookie(request);
      const member = token
        ? options.store.memberForSession(
            token,
            new Date(now()).toISOString(),
          )
        : null;
      if (
        !member ||
        !token ||
        !options.store.requestDeletion(token, new Date(now()).toISOString())
      )
        return withCors(
          request,
          json({ error: "unauthorized" }, 401),
          webOrigin,
        );
      // HANDLE-BARE-HOST-WEBCCHAT-PROXY ⓒ1 (#39056): 원본 회원 세션 폐기 → 파생
      // 웹채팅 세션도 폐기한다(원본 폐기 → 파생 폐기 체인).
      options.webChatHandoff?.revokeDerivedForMember(member.id);
        const response = json({ deletionRequested: true }, 202);
        response.headers.append("set-cookie", expiredCookie());
        return withCors(request, response, webOrigin);
      }
      if (
        path === "/v1/members/sessions" ||
        path.startsWith("/v1/members/sessions/")
      ) {
        const save =
          request.method === "POST" && path === "/v1/members/sessions";
        const readList =
          request.method === "GET" && path === "/v1/members/sessions";
        const readOne =
          request.method === "GET" && path.startsWith("/v1/members/sessions/");
        if (!save && !readList && !readOne)
          return withCors(
            request,
            json({ error: "method-not-allowed" }, 405),
            webOrigin,
          );
        const bearer = /^Bearer\s+(.+)$/i
          .exec(request.headers.get("authorization") ?? "")?.[1]
          ?.trim();
        const memberSession = sessionFromCookie(request);
        let memberId: string | null;
        try {
          const member = memberSession
            ? options.store.memberForSession(
                memberSession,
                new Date(now()).toISOString(),
              )
            : null;
          memberId = bearer?.startsWith("aps_")
            ? (options.resolveVerifiedMemberOwner?.(bearer, options.store)
                ?.memberId ?? null)
            : (member?.id ?? null);
        } catch {
          debug.log(
            "members",
            "sessions-unavailable",
            { reason: "ledger-unavailable" },
            { level: "warn" },
          );
          return withCors(
            request,
            json({ error: "unavailable" }, 503),
            webOrigin,
          );
        }
        if (!memberId)
          return withCors(
            request,
            json({ error: "unauthorized" }, 401),
            webOrigin,
          );
        let sessions: MemberSessionService | undefined;
        try {
          sessions = options.memberSessions ?? options.openMemberSessions?.();
        } catch (error) {
          debug.log(
            "members",
            "sessions-unavailable",
            {
              reason:
                error instanceof MemberSessionAccessError
                  ? error.reason
                  : "ledger-unavailable",
            },
            { level: "warn" },
          );
          return withCors(
            request,
            json({ error: "unavailable" }, 503),
            webOrigin,
          );
        }
        if (!sessions)
          return withCors(
            request,
            json({ error: "unavailable" }, 503),
            webOrigin,
          );
        try {
          if (save) {
            let body: unknown;
            try {
              body = await readJson(request);
            } catch {
              return withCors(
                request,
                json({ error: "invalid-request" }, 400),
                webOrigin,
              );
            }
            if (!body || typeof body !== "object" || Array.isArray(body))
              return withCors(
                request,
                json({ error: "invalid-request" }, 400),
                webOrigin,
              );
            const input = body as Record<string, unknown>;
            if (
              Object.keys(input).length !== 1 ||
              typeof input.content !== "string"
            ) {
              return withCors(
                request,
                json({ error: "invalid-request" }, 400),
                webOrigin,
              );
            }
            try {
              const saved = sessions.saveTurn(memberId, input.content);
              return withCors(
                request,
                json({ ok: true, sessionId: saved.sessionId }),
                webOrigin,
              );
            } catch (error) {
              if (
                error instanceof MemberSessionAccessError &&
                error.reason === "path-rejected"
              ) {
                return withCors(
                  request,
                  json({ error: "invalid-request" }, 400),
                  webOrigin,
                );
              }
              debug.log(
                "members",
                "sessions-unavailable",
                {
                  reason:
                    error instanceof MemberSessionAccessError
                      ? error.reason
                      : "ledger-unavailable",
                },
                { level: "warn" },
              );
              return withCors(
                request,
                json({ error: "unavailable" }, 503),
                webOrigin,
              );
            }
          }
          if (readList) {
            const cards = sessions.list(memberId);
            return withCors(
              request,
              json({ ok: true, sessions: cards, total: cards.length }),
              webOrigin,
            );
          }
          let sessionId: string;
          try {
            sessionId = decodeURIComponent(
              path.slice("/v1/members/sessions/".length),
            );
          } catch {
            return withCors(
              request,
              json({ error: "not-found" }, 404),
              webOrigin,
            );
          }
          if (sessionId.includes("/") || !MEMBER_SESSION_ID.test(sessionId)) {
            return withCors(
              request,
              json({ error: "not-found" }, 404),
              webOrigin,
            );
          }
          const transcript = sessions.read(memberId, sessionId);
          if (!transcript)
            return withCors(
              request,
              json({ error: "not-found" }, 404),
              webOrigin,
            );
          return withCors(
            request,
            json({ ok: true, exists: true, messages: transcript.messages }),
            webOrigin,
          );
        } catch (error) {
          debug.log(
            "members",
            "sessions-unavailable",
            {
              reason:
                error instanceof MemberSessionAccessError
                  ? error.reason
                  : "ledger-unavailable",
            },
            { level: "warn" },
          );
          return withCors(
            request,
            json({ error: "unavailable" }, 503),
            webOrigin,
          );
        }
      }
      if (path === "/v1/members")
        return withCors(
          request,
          json({ error: "method-not-allowed" }, 405),
          webOrigin,
        );
      return withCors(request, json({ error: "not-found" }, 404), webOrigin);
    },
  };
}

/** Builds the daemon's singleton member API only when its deployment URLs are explicitly configured. */
export function createConfiguredMembersApi(
  options: Pick<
    MembersApiOptions,
    | "issueOwnerSession"
    | "appMounted"
    | "resolveVerifiedOwner"
    | "resolveVerifiedMemberOwner"
    | "publicAppUrl"
    | "pinPublicHandle"
    | "webChatServing"
    | "webChatHandoff"
    | "capabilityProviders"
    | "runTryExample"
    | "now"
    | "deploymentGrants"
    | "deploymentApprovals"
  > & {
    /** Isolated entrypoint tests supply a store and provider; production creates both. */
    store?: MemberStore;
    google?: GoogleSignin;
    enterpriseDbPath?: string;
  } = {},
): MembersApi | null {
  const redirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim();
  if (!redirectUri) return null;
  const reservedJoosungGoogleEmailSha256 =
    process.env.ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256?.trim();
  const store =
    options.store ??
    createMemberStore({
      ...(reservedJoosungGoogleEmailSha256
        ? { reservedJoosungGoogleEmailSha256 }
        : {}),
    });
  let appLifecycle: AppLifecycleStore | undefined;
  const getAppLifecycle = () => (appLifecycle ??= createAppLifecycleStore());
  const eventCode = process.env.KAIST_MEMBER_EVENT_CODE?.trim();
  const maxUses = Number(process.env.KAIST_MEMBER_EVENT_MAX_USES);
  if (eventCode && Number.isSafeInteger(maxUses) && maxUses > 0)
    store.provisionEventCode({ code: eventCode, maxUses });
  store.provisionEventCode({ code: KCB_EVENT_CODE, ...KCB_SIGNUP_WINDOW });
  const google =
    options.google ??
    createGoogleSignin({
      clientId: () => getSecretAsync("GOOGLE_OAUTH_CLIENT_ID"),
      clientSecret: () => getSecretAsync("GOOGLE_OAUTH_CLIENT_SECRET"),
      stateEncryptionKey: () =>
        getSecretAsync("GOOGLE_OAUTH_STATE_ENCRYPTION_KEY"),
      redirectUri,
      store,
    });
  // SIGNUP-CALLBACK-HANDLE-STEP: with the env unset, handle-less members land on the site handle
  // step (MK #88395: elanous.ai/members serves it); the API host serves no /signup/complete page.
  const successRedirectUri =
    process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI?.trim() ||
    "https://elanous.ai/members/";
  const webOrigin =
    process.env.MEMBER_SIGNUP_WEB_ORIGIN?.trim() ||
    new URL(successRedirectUri).origin;
  let memberSessionService: MemberSessionService | undefined;
  const mobileClientIds = (process.env.GOOGLE_MOBILE_OAUTH_CLIENT_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const mobileVerifier =
    mobileClientIds.length > 0
      ? createMobileGoogleIdTokenVerifier(mobileClientIds)
      : undefined;
  const appAuthRedirectUris = (process.env.MEMBER_APP_AUTH_REDIRECT_URIS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return createMembersApi({
    enterpriseDbPath: options.enterpriseDbPath ?? (options.store ? undefined : defaultMembersSqlitePath()),
    ...(options.pinPublicHandle
      ? { pinPublicHandle: options.pinPublicHandle }
      : {}),
    ...(options.webChatServing
      ? { webChatServing: options.webChatServing }
      : {}),
    ...(options.webChatHandoff
      ? { webChatHandoff: options.webChatHandoff }
      : {}),
    store,
    google,
    successRedirectUri,
    webOrigin,
    getAppLifecycle,
    ...(options.deploymentGrants
      ? { deploymentGrants: options.deploymentGrants }
      : {}),
    ...(options.deploymentApprovals
      ? { deploymentApprovals: options.deploymentApprovals }
      : {}),
    kcbSuccessRedirectUri:
      process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI?.trim() ||
      new URL("/app/board/", webOrigin).toString(),
    ...(options.now ? { now: options.now } : {}),
    getNewsletterCountToken: () =>
      getSecretAsync("NEWSLETTER_COUNT_READ_TOKEN"),
    appAuthRedirectUris,
    ...(mobileVerifier ? { verifyMobileGoogleIdToken: mobileVerifier } : {}),
    ...(options.issueOwnerSession
      ? { issueOwnerSession: options.issueOwnerSession }
      : {}),
    ...(options.appMounted ? { appMounted: options.appMounted } : {}),
    ...(options.resolveVerifiedOwner
      ? { resolveVerifiedOwner: options.resolveVerifiedOwner }
      : {}),
    ...(options.resolveVerifiedMemberOwner
      ? { resolveVerifiedMemberOwner: options.resolveVerifiedMemberOwner }
      : {}),
    ...(options.publicAppUrl ? { publicAppUrl: options.publicAppUrl } : {}),
    ...(options.capabilityProviders
      ? { capabilityProviders: options.capabilityProviders }
      : {}),
    runTryExample: options.runTryExample ?? runKcbTryExample,
    openMemberSessions: () => {
      memberSessionService ??= createMemberSessionService({
        directory: join(nexusRootDir(), "members", "session-owners"),
        sessionRoot: sessionRoot(),
      });
      return memberSessionService;
    },
  });
}

export interface GoogleMobileIdTokenClaims {
  readonly iss?: unknown;
  readonly aud?: unknown;
  readonly exp?: unknown;
  readonly sub?: unknown;
}

/** Exact issuer, an allowlisted native audience, an unexpired token, and a non-empty subject are required. */
export function googleMobileSubjectFromClaims(
  claims: GoogleMobileIdTokenClaims | undefined,
  allowedAudiences: readonly string[],
  now = Date.now(),
): string | null {
  if (
    !claims ||
    !allowedAudiences.length ||
    (claims.iss !== "accounts.google.com" &&
      claims.iss !== "https://accounts.google.com") ||
    typeof claims.aud !== "string" ||
    !allowedAudiences.includes(claims.aud) ||
    typeof claims.exp !== "number" ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp * 1_000 <= now ||
    typeof claims.sub !== "string" ||
    !claims.sub.trim() ||
    claims.sub.length > 256
  )
    return null;
  return claims.sub;
}

function createMobileGoogleIdTokenVerifier(
  audiences: readonly string[],
): (idToken: string) => Promise<string | null> {
  const client = new OAuth2Client();
  return async (idToken) => {
    if (!idToken || idToken.length > 8_192) return null;
    try {
      const ticket = await client.verifyIdToken({
        idToken,
        audience: [...audiences],
      });
      return googleMobileSubjectFromClaims(ticket.getPayload(), audiences);
    } catch (error) {
      const failure = error as {
        name?: unknown;
        response?: { status?: unknown };
      };
      if (failure?.name === "GaxiosError") {
        const status =
          typeof failure.response?.status === "number"
            ? failure.response.status
            : undefined;
        if (status === undefined || status === 429 || status >= 500)
          throw new GoogleMobileVerificationUnavailableError();
      }
      return null;
    }
  };
}
