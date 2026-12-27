import { createPublicKey, sign, type KeyLike } from 'node:crypto';
import { enrollmentPolicy as policy } from './enrollment-policy.js';
import { memberRelayHostProofMessage } from './member-host-proof.js';
import { managedHostKeyProofMessage, type ManagedHostRouteAttestationPayload } from './managed-host-enrollment.js';
export interface HostEnrollmentClientOptions {
    nexusUrl: string;
    readMemberKey: () => string | Promise<string>;
    fetchImpl?: typeof fetch;
    takeover?: boolean;
    onEnrolled?: (lease: ManagedHostRouteAttestationPayload) => void;
}
/** The member service's own answer, kept as its number so a caller can say which of the reasons it is. */
export class RelayEnrollmentAnswerError extends Error {
    constructor(readonly status: number) {
        // 4xx is an answer about this member or computer; asking again at once gets the same one.
        super(status >= 400 && status < 500 && status !== 429 ? 'member relay enrollment refused' : 'member relay enrollment unavailable');
    }
}
export async function enrollRelayHost(input: {
    config: HostEnrollmentClientOptions;
    relayUrl: URL;
    serverId: string;
    signingKey: KeyLike;
    signal?: AbortSignal;
}) {
    const origin = new URL(input.config.nexusUrl);
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
        throw new Error('invalid member enrollment origin');
    const relay = new URL('/v1/relay/host-enroll', input.relayUrl);
    relay.protocol = relay.protocol === 'wss:' ? 'https:' : 'http:';
    const fetcher = input.config.fetchImpl ?? fetch;
    const hostSigningPublicKey = createPublicKey(input.signingKey).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
    let takeover = input.config.takeover === true;
    let currentAttestation: ManagedHostRouteAttestationPayload | undefined;
    async function issue(): Promise<number | undefined> {
        const body = { serverId: input.serverId, hostSigningPublicKey, ...(takeover ? { takeover: true } : {}) };
        const signal = input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(policy.requestTimeoutMs)]) : AbortSignal.timeout(policy.requestTimeoutMs);
        const response = await fetcher(new URL('/v1/members/relay/enroll', origin), { method: 'POST', headers: { authorization: 'Bearer ' + await input.config.readMemberKey(), 'content-type': 'application/json' }, body: JSON.stringify({ ...body, hostKeyProof: sign(null, memberRelayHostProofMessage(body), input.signingKey).toString('base64url') }), signal, redirect: 'error', cache: 'no-store' });
        // COMPAT(relay-enrollment-404) · introduced 2026-12-25 · remove once all supported members/relays implement enrollment.
        if (response.status === 404) {
            await response.body?.cancel();
            return undefined;
        }
        if (!response.ok) {
            await response.body?.cancel();
            throw new RelayEnrollmentAnswerError(response.status);
        }
        const value = await response.json() as {
            attestation: ManagedHostRouteAttestationPayload;
            issuerSignature: string;
        };
        const a = value.attestation;
        const expiry = Date.parse(a?.expiresAt);
        if (a?.serverId !== input.serverId || a.hostSigningPublicKey !== hostSigningPublicKey || !Number.isFinite(expiry) || expiry <= Date.now())
            throw new Error('invalid member enrollment lease');
        const enrolled = await fetcher(relay, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...value, hostKeyProof: sign(null, managedHostKeyProofMessage(a), input.signingKey).toString('base64url') }), signal, redirect: 'error', cache: 'no-store' });
        if (enrolled.status === 404) {
            await enrolled.body?.cancel();
            return undefined;
        }
        if (!enrolled.ok) {
            const error = await enrolled.json().catch(() => ({}));
            throw new Error(error.error === 'route-slot-conflict' ? 'another computer already answers this address' : 'relay enrollment refused');
        }
        await enrolled.body?.cancel();
        takeover = false;
        currentAttestation = a;
        return expiry;
    }
    // Probe the optional relay route before asking the member service for a signing lease.
    // This preserves existing statically pinned installations when enrollment is disabled.
    const probe = await fetcher(relay, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', redirect: 'error', signal: input.signal ? AbortSignal.any([input.signal, AbortSignal.timeout(policy.requestTimeoutMs)]) : AbortSignal.timeout(policy.requestTimeoutMs) });
    const unavailable = probe.status === 404;
    await probe.body?.cancel();
    if (!unavailable && probe.status !== 400)
        throw new Error('relay enrollment unavailable');
    const initialExpiry = unavailable ? undefined : await issue();
    let stopped = false, renewal: ReturnType<typeof setTimeout> | undefined, deadline: ReturnType<typeof setTimeout> | undefined;
    function stop() { stopped = true; if (renewal)
        clearTimeout(renewal); if (deadline)
        clearTimeout(deadline); input.signal?.removeEventListener('abort', stop); }
    input.signal?.addEventListener('abort', stop, { once: true });
    return { enrolled: initialExpiry !== undefined, attestation: currentAttestation, stop, start(onExpiry: () => void) {
            if (initialExpiry === undefined || stopped)
                return;
            if (currentAttestation)
                input.config.onEnrolled?.(currentAttestation);
            let expiry = initialExpiry, backoff = policy.retryInitialMs;
            function armDeadline() { if (deadline)
                clearTimeout(deadline); deadline = setTimeout(() => { stop(); onExpiry(); }, Math.max(0, expiry - Date.now())); deadline.unref?.(); }
            function schedule(delay: number) { renewal = setTimeout(() => void renew(), delay); renewal.unref?.(); }
            function scheduleLease() { schedule(Math.max(0, (expiry - Date.now()) * (policy.renewFraction + Math.random() * policy.renewJitterFraction))); }
            async function renew() {
                try {
                    const next = await issue();
                    if (stopped)
                        return;
                    if (next === undefined) {
                        stop();
                        onExpiry();
                        return;
                    }
                    expiry = next;
                    if (currentAttestation)
                        input.config.onEnrolled?.(currentAttestation);
                    backoff = policy.retryInitialMs;
                    armDeadline();
                    scheduleLease();
                }
                catch {
                    if (stopped)
                        return;
                    schedule(Math.min(backoff * (1 + Math.random() * policy.renewJitterFraction), Math.max(0, expiry - Date.now())));
                    backoff = Math.min(backoff * 2, policy.retryMaxMs);
                }
            }
            armDeadline();
            scheduleLease();
        } };
}
