import { afterEach, describe, expect, test } from "bun:test";
import {
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import {
  acceptDaemonChannel,
  challengeMessage,
  generateDaemonKeyPair,
  serverIdFromPublicKey,
} from "./channel.js";
import { MuxDecoder, MuxEncoder, MuxStreamState } from "./mux.js";
import {
  managedHostAttestationMessage,
  managedHostKeyProofMessage,
  startRelayServer,
  type ManagedHostEnrollmentRequest,
  type ManagedHostRouteAttestationPayload,
} from "./relay-server.js";

type Relay = ReturnType<typeof startRelayServer>;
type Message = string | Uint8Array;

const servers: Relay[] = [];
const openSockets: WebSocket[] = [];
const inbox = new WeakMap<WebSocket, Message[]>();
const waiters = new WeakMap<WebSocket, (value: Message) => void>();
const closeEvents = new WeakMap<WebSocket, CloseEvent>();
const closeWaiters = new WeakMap<WebSocket, (value: CloseEvent) => void>();

afterEach(() => {
  while (openSockets.length) openSockets.pop()?.close();
  while (servers.length) servers.pop()?.stop();
});

function makeEd25519KeyPair() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("base64url");
  return { pair, publicKey };
}

async function makeHostIdentity() {
  const signing = makeEd25519KeyPair();
  const daemon = await generateDaemonKeyPair();
  const serverId = serverIdFromPublicKey(daemon.publicKey);
  return {
    signingPair: signing.pair,
    signingPublicKey: signing.publicKey,
    daemon,
    serverId,
  };
}

function buildEnrollmentRequest(input: {
  issuerPair: { publicKey: KeyObject; privateKey: KeyObject };
  hostSigningPair: { publicKey: KeyObject; privateKey: KeyObject };
  attestation: ManagedHostRouteAttestationPayload;
}): ManagedHostEnrollmentRequest {
  const issuerSignature = sign(
    null,
    managedHostAttestationMessage(input.attestation),
    input.issuerPair.privateKey,
  ).toString("base64url");
  const hostKeyProof = sign(
    null,
    managedHostKeyProofMessage(input.attestation),
    input.hostSigningPair.privateKey,
  ).toString("base64url");
  return {
    attestation: input.attestation,
    issuerSignature,
    hostKeyProof,
  };
}

function connectWs(url: string, protocols?: string[]): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, protocols);
    openSockets.push(ws);
    ws.binaryType = "arraybuffer";
    inbox.set(ws, []);
    ws.addEventListener("message", (event) => {
      const value =
        typeof event.data === "string"
          ? event.data
          : new Uint8Array(event.data as ArrayBuffer);
      const waiter = waiters.get(ws);
      if (waiter) {
        waiters.delete(ws);
        waiter(value);
      } else {
        inbox.get(ws)!.push(value);
      }
    });
    ws.addEventListener("close", (event) => {
      closeEvents.set(ws, event);
      closeWaiters.get(ws)?.(event);
      closeWaiters.delete(ws);
    });
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error("ws connect failed")), {
      once: true,
    });
  });
}

function nextMessage(ws: WebSocket): Promise<Message> {
  const queued = inbox.get(ws)?.shift();
  if (queued !== undefined) return Promise.resolve(queued);
  return new Promise((resolve, reject) => {
    const waitLimit = 2_000;
    const timer = setTimeout(
      () => reject(new Error("message timeout")),
      waitLimit,
    );
    waiters.set(ws, (value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

function waitClosed(ws: WebSocket): Promise<CloseEvent> {
  const existing = closeEvents.get(ws);
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const waitLimit = 2_000;
    const timer = setTimeout(
      () => reject(new Error("close timeout")),
      waitLimit,
    );
    closeWaiters.set(ws, (event) => {
      clearTimeout(timer);
      resolve(event);
    });
  });
}

function prefixClientId(clientId: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(payload.length + 4);
  new DataView(out.buffer).setUint32(0, clientId, false);
  out.set(payload, 4);
  return out;
}

describe("RELAY-MANAGED-HOST-ENROLLMENT (TC #75136)", () => {
  test("enrolls a new host without static trustedHostKeys, enforces relay challenge, and serves its trial URL with zero operator intervention", async () => {
    const issuer = makeEd25519KeyPair();
    const hostId = await makeHostIdentity();
    const attackerKey = makeEd25519KeyPair();
    let nowMs = Date.parse("2026-12-01T12:00:00.000Z");

    const relay = startRelayServer({
      hostname: "127.0.0.1",
      port: 0,
      publicDomain: "elanous.app",
      memberRequired: true,
      validateMemberToken: async (token) =>
        token === "emt_alice_host_token" ? { memberId: "mem-alice" } : null,
      managedHostEnrollment: {
        issuerPublicKeys: new Map([["issuer-prod-1", issuer.publicKey]]),
        now: () => nowMs,
      },
    });
    servers.push(relay);

    // 1) Before enrollment: unknown serverId is rejected on WS upgrade (403) and trial URL is 404.
    const preHostRes = await fetch(
      `http://127.0.0.1:${relay.port}/host?serverId=${hostId.serverId}`,
      { headers: { upgrade: "websocket" } },
    );
    expect(preHostRes.status).toBe(403);
    const prePublicRes = await fetch(`http://127.0.0.1:${relay.port}/hello`, {
      headers: { host: "demo--alice.elanous.app" },
    });
    expect(prePublicRes.status).toBe(404);

    // 2) Enroll host + owner<->app slot via signed issuer route-attest + host key ownership proof.
    const attestation: ManagedHostRouteAttestationPayload = {
      schema: "elanous-relay-host-enroll/v1",
      issuerId: "issuer-prod-1",
      serverId: hostId.serverId,
      hostSigningPublicKey: hostId.signingPublicKey,
      ownerMemberId: "mem-alice",
      user: "alice",
      app: "demo",
      nonce: "enroll-nonce-00000001",
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 3_600_000).toISOString(),
    };
    const enrollRes = await fetch(
      `http://127.0.0.1:${relay.port}/v1/relay/host-enroll`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildEnrollmentRequest({
            issuerPair: issuer.pair,
            hostSigningPair: hostId.signingPair,
            attestation,
          }),
        ),
      },
    );
    expect(enrollRes.status).toBe(201);
    const enrolledBody = (await enrollRes.json()) as {
      enrolled: boolean;
      serverId: string;
      ownerMemberId: string;
      user: string;
      app: string;
    };
    expect(enrolledBody.enrolled).toBe(true);
    expect(enrolledBody.serverId).toBe(hostId.serverId);
    expect(enrolledBody.ownerMemberId).toBe("mem-alice");
    expect(enrolledBody.user).toBe("alice");
    expect(enrolledBody.app).toBe("demo");

    // 3) Relay challenge-response is STILL enforced: forged challenge signature closes with 1008.
    const badWs = await connectWs(
      `ws://127.0.0.1:${relay.port}/host?serverId=${hostId.serverId}`,
      ["emt_alice_host_token"],
    );
    const badChallenge = JSON.parse((await nextMessage(badWs)) as string) as {
      type: string;
      nonce: string;
    };
    expect(badChallenge.type).toBe("challenge");
    badWs.send(
      JSON.stringify({
        type: "auth",
        publicKey: hostId.signingPublicKey,
        signature: sign(
          null,
          challengeMessage(hostId.serverId, badChallenge.nonce),
          attackerKey.pair.privateKey,
        ).toString("base64url"),
      }),
    );
    const badClose = await waitClosed(badWs);
    expect(badClose.code).toBe(1008);

    // 4) Real enrolled host passes relay challenge, publishes X25519 key, and serves trial URL.
    const hostWs = await connectWs(
      `ws://127.0.0.1:${relay.port}/host?serverId=${hostId.serverId}`,
      ["emt_alice_host_token"],
    );
    const challenge = JSON.parse((await nextMessage(hostWs)) as string) as {
      type: string;
      nonce: string;
    };
    expect(challenge.type).toBe("challenge");
    hostWs.send(
      JSON.stringify({
        type: "auth",
        publicKey: hostId.signingPublicKey,
        signature: sign(
          null,
          challengeMessage(hostId.serverId, challenge.nonce),
          hostId.signingPair.privateKey,
        ).toString("base64url"),
      }),
    );
    const authed = JSON.parse((await nextMessage(hostWs)) as string) as {
      type: string;
      capabilities?: string[];
    };
    expect(authed.type).toBe("authenticated");
    expect(authed.capabilities).toEqual(["public-http-v1"]);

    hostWs.send(
      JSON.stringify({
        type: "host-public-key",
        publicKey: Buffer.from(hostId.daemon.publicKey).toString("base64url"),
      }),
    );
    const keyAck = JSON.parse((await nextMessage(hostWs)) as string) as {
      type: string;
    };
    expect(keyAck.type).toBe("host-public-key-accepted");

    // 5) Anonymous visitor opens trial URL https://demo--alice.elanous.app/hello.
    const publicFetchPromise = fetch(`http://127.0.0.1:${relay.port}/hello`, {
      headers: { host: "demo--alice.elanous.app" },
    });

    const keyFrame = (await nextMessage(hostWs)) as Uint8Array;
    expect(keyFrame instanceof Uint8Array).toBe(true);
    const clientId = new DataView(
      keyFrame.buffer,
      keyFrame.byteOffset,
      4,
    ).getUint32(0, false);
    const phonePubKey = keyFrame.subarray(4);
    const channelRes = await acceptDaemonChannel(hostId.daemon, phonePubKey);
    expect(channelRes.ok).toBe(true);
    if (!channelRes.ok) throw new Error("channel failed");
    const channel = channelRes.value;
    const state = new MuxStreamState();
    const decoder = new MuxDecoder(state);
    const encoder = new MuxEncoder(state);

    // Read open + end frames from relay.
    const firstFrame = (await nextMessage(hostWs)) as Uint8Array;
    const opened = channel.open(firstFrame.subarray(4));
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("open failed");
    const decoded = decoder.decode(opened.value);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) throw new Error("decode failed");
    expect(decoded.value.kind).toBe("open");

    // Drain end frame.
    const endFrame = (await nextMessage(hostWs)) as Uint8Array;
    const endOpened = channel.open(endFrame.subarray(4));
    expect(endOpened.ok).toBe(true);

    // Send response envelope + close frame back through encrypted relay channel.
    const envelope = JSON.stringify({
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: Buffer.from("hello from enrolled host", "utf8").toString("base64"),
    });
    const dataFrame = encoder.encode({
      streamId: 1,
      kind: "data",
      data: new TextEncoder().encode(envelope),
    });
    const closeFrame = encoder.encode({
      streamId: 1,
      kind: "close",
      reason: "ok",
    });
    expect(dataFrame.ok && closeFrame.ok).toBe(true);
    if (!dataFrame.ok || !closeFrame.ok) throw new Error("encode failed");
    const sealedData = channel.seal(dataFrame.value);
    const sealedClose = channel.seal(closeFrame.value);
    expect(sealedData.ok && sealedClose.ok).toBe(true);
    if (!sealedData.ok || !sealedClose.ok) throw new Error("seal failed");
    hostWs.send(prefixClientId(clientId, sealedData.value));
    hostWs.send(prefixClientId(clientId, sealedClose.value));

    const publicRes = await publicFetchPromise;
    expect(publicRes.status).toBe(200);
    expect(await publicRes.text()).toBe("hello from enrolled host");

    // 6) Non-attested app slot for the same user stays closed (not anonymously readable).
    const otherAppRes = await fetch(`http://127.0.0.1:${relay.port}/hello`, {
      headers: { host: "other--alice.elanous.app" },
    });
    expect(otherAppRes.status).toBe(401);

    // 7) Once attestation expires, trial URL immediately fails closed (404) and new WS host is 403.
    nowMs += 3_600_001;
    const expiredPublicRes = await fetch(
      `http://127.0.0.1:${relay.port}/hello`,
      { headers: { host: "demo--alice.elanous.app" } },
    );
    expect(expiredPublicRes.status).toBe(404);
    const expiredHostRes = await fetch(
      `http://127.0.0.1:${relay.port}/host?serverId=${hostId.serverId}`,
      { headers: { upgrade: "websocket" } },
    );
    expect(expiredHostRes.status).toBe(403);
  });

  test("rejects untrusted issuer, bad signatures, bad key proof, replay nonce, expiry, and static/dynamic conflicts", async () => {
    const issuer = makeEd25519KeyPair();
    const rogueIssuer = makeEd25519KeyPair();
    const staticHost = await makeHostIdentity();
    const hostA = await makeHostIdentity();
    const hostB = await makeHostIdentity();
    const nowMs = Date.parse("2026-12-01T12:00:00.000Z");

    const relay = startRelayServer({
      hostname: "127.0.0.1",
      port: 0,
      publicDomain: "elanous.app",
      memberRequired: true,
      trustedHostKeys: new Map([
        [staticHost.serverId, staticHost.signingPublicKey],
      ]),
      hostOwnerMemberIds: new Map([[staticHost.serverId, "mem-static"]]),
      publicDispatchRoutes: new Map([
        [
          "pinned",
          { serverId: staticHost.serverId, ownerMemberId: "mem-static" },
        ],
      ]),
      validateMemberToken: async () => null,
      managedHostEnrollment: {
        issuerPublicKeys: new Map([["issuer-main", issuer.publicKey]]),
        maxAttestationTtlMs: 3_600_000,
        now: () => nowMs,
      },
    });
    servers.push(relay);

    const makeAtt = (
      overrides: Partial<ManagedHostRouteAttestationPayload> = {},
    ): ManagedHostRouteAttestationPayload => ({
      schema: "elanous-relay-host-enroll/v1",
      issuerId: "issuer-main",
      serverId: hostA.serverId,
      hostSigningPublicKey: hostA.signingPublicKey,
      ownerMemberId: "mem-alice",
      user: "alice",
      app: "app1",
      nonce: "nonce-unique-000001",
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 1_800_000).toISOString(),
      ...overrides,
    });

    // Unknown issuer -> 403
    const unknownIssuer = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: rogueIssuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({ issuerId: "issuer-rogue" }),
      }),
    );
    expect(unknownIssuer.ok).toBe(false);
    if (!unknownIssuer.ok) {
      expect(unknownIssuer.code).toBe("unknown-issuer");
      expect(unknownIssuer.status).toBe(403);
    }

    // Wrong issuer signature -> 401
    const badIssuerSig = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: rogueIssuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({ nonce: "nonce-unique-000002" }),
      }),
    );
    expect(badIssuerSig.ok).toBe(false);
    if (!badIssuerSig.ok) {
      expect(badIssuerSig.code).toBe("invalid-issuer-signature");
      expect(badIssuerSig.status).toBe(401);
    }

    // Wrong host key ownership proof -> 401
    const badKeyProof = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostB.signingPair,
        attestation: makeAtt({ nonce: "nonce-unique-000003" }),
      }),
    );
    expect(badKeyProof.ok).toBe(false);
    if (!badKeyProof.ok) {
      expect(badKeyProof.code).toBe("invalid-host-key-proof");
      expect(badKeyProof.status).toBe(401);
    }

    // Expired attestation -> 401
    const expired = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000004",
          issuedAt: new Date(nowMs - 600_000).toISOString(),
          expiresAt: new Date(nowMs - 1_000).toISOString(),
        }),
      }),
    );
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.code).toBe("attestation-expired");
      expect(expired.status).toBe(401);
    }

    // TTL exceeded -> 400
    const ttlTooLong = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000005",
          expiresAt: new Date(nowMs + 7_200_000).toISOString(),
        }),
      }),
    );
    expect(ttlTooLong.ok).toBe(false);
    if (!ttlTooLong.ok) {
      expect(ttlTooLong.code).toBe("attestation-ttl-exceeded");
      expect(ttlTooLong.status).toBe(400);
    }

    // Reserved slot label -> 400
    const reservedSlot = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000006",
          app: "admin",
        }),
      }),
    );
    expect(reservedSlot.ok).toBe(false);
    if (!reservedSlot.ok) {
      expect(reservedSlot.code).toBe("invalid-slot");
      expect(reservedSlot.status).toBe(400);
    }

    // Static host key conflict -> 409
    const staticKeyConflict = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000007",
          serverId: staticHost.serverId,
          hostSigningPublicKey: hostA.signingPublicKey,
          ownerMemberId: "mem-static",
          user: "pinned",
        }),
      }),
    );
    expect(staticKeyConflict.ok).toBe(false);
    if (!staticKeyConflict.ok) {
      expect(staticKeyConflict.code).toBe("host-key-conflict");
      expect(staticKeyConflict.status).toBe(409);
    }

    // Static handle conflict -> 409
    const staticRouteConflict = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000008",
          user: "pinned",
        }),
      }),
    );
    expect(staticRouteConflict.ok).toBe(false);
    if (!staticRouteConflict.ok) {
      expect(staticRouteConflict.code).toBe("route-slot-conflict");
      expect(staticRouteConflict.status).toBe(409);
    }

    // First valid enrollment succeeds
    const validReq = buildEnrollmentRequest({
      issuerPair: issuer.pair,
      hostSigningPair: hostA.signingPair,
      attestation: makeAtt({ nonce: "nonce-unique-000009" }),
    });
    const first = relay.enrollManagedHost(validReq);
    expect(first.ok).toBe(true);

    // Replaying exact same nonce -> 409
    const replay = relay.enrollManagedHost(validReq);
    expect(replay.ok).toBe(false);
    if (!replay.ok) {
      expect(replay.code).toBe("nonce-replayed");
      expect(replay.status).toBe(409);
    }

    // Same owner enrolling second app on same host with fresh nonce -> succeeds
    const secondApp = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000010",
          app: "app2",
        }),
      }),
    );
    expect(secondApp.ok).toBe(true);

    // Different host trying to steal alice's handle -> 409
    const handleHijack = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostB.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000011",
          serverId: hostB.serverId,
          hostSigningPublicKey: hostB.signingPublicKey,
          ownerMemberId: "mem-bob",
          user: "alice",
          app: "evil",
        }),
      }),
    );
    expect(handleHijack.ok).toBe(false);
    if (!handleHijack.ok) {
      expect(handleHijack.code).toBe("route-slot-conflict");
      expect(handleHijack.status).toBe(409);
    }

    // Same serverId trying to switch owner -> 409
    const ownerHijack = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostA.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000012",
          ownerMemberId: "mem-other",
        }),
      }),
    );
    expect(ownerHijack.ok).toBe(false);
    if (!ownerHijack.ok) {
      expect(ownerHijack.code).toBe("owner-conflict");
      expect(ownerHijack.status).toBe(409);
    }

    // Same serverId trying to switch key -> 409
    const keyHijack = relay.enrollManagedHost(
      buildEnrollmentRequest({
        issuerPair: issuer.pair,
        hostSigningPair: hostB.signingPair,
        attestation: makeAtt({
          nonce: "nonce-unique-000013",
          hostSigningPublicKey: hostB.signingPublicKey,
        }),
      }),
    );
    expect(keyHijack.ok).toBe(false);
    if (!keyHijack.ok) {
      expect(keyHijack.code).toBe("host-key-conflict");
      expect(keyHijack.status).toBe(409);
    }
  });
});
