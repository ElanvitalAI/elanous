import assert from 'node:assert/strict';
import { createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerMemberConnectCommands } from '../../../cli/member-connect-cli.js';
import { registerMemberKeyTokenCommands } from '../../../cli/member-key-token-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { tuiMemberSessionPath } from '../../../tui/member-session-contract.js';
import { ManagedHostEnrollmentRegistry, managedHostAttestationMessage, type ManagedHostRouteAttestationPayload } from '../../../relay/managed-host-enrollment.js';
import type { SimWorldScenario } from '../types.js';

// Public RFC 7748 and RFC 8032 test vectors, not credentials. Preexisting identities avoid
// generating keys; the product still reads and signs with its normal identity path.
const identity = {
    version: 1,
    daemonKeys: {
        secretKey: Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex').toString('base64'),
        publicKey: Buffer.from('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'hex').toString('base64'),
    },
    hostSigningPrivateKey: '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g\n-----END PRIVATE KEY-----\n',
    hostSigningPublicKey: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
};

type Fault = '403' | '500' | 'signature' | 'none';
async function withComputer<T>(parent: string, fault: Fault, body: (device: {
    command(args: string[]): Promise<{ output: string[]; exits: number[] }>;
    setFault(value: Fault): void; attempts(): number; registered(): boolean; connectionKept(): boolean;
    root: string;
}) => Promise<T>, faultSequence: readonly Fault[] = []): Promise<T> {
    const root = mkdtempSync(join(parent, 'computer-'));
    const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    let attempts = 0;
    const registry = new ManagedHostEnrollmentRegistry({ issuerPublicKeys: new Map([['synthetic', identity.hostSigningPublicKey]]) });
    const issuer = createPrivateKey(identity.hostSigningPrivateKey);
    try {
        mkdirSync(join(root, 'relay'), { mode: 0o700 });
        writeFileSync(join(root, 'relay', 'host-identity.json'), JSON.stringify(identity), { mode: 0o600 });
        const handoff = join(root, 'approved.json');
        writeFileSync(handoff, JSON.stringify({ code: 'synthetic', state: 'synthetic', codeVerifier: 'synthetic' }), { mode: 0o600 });
        const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.origin === 'https://api.elanous.ai' && url.pathname === '/v1/members/app-slot/exchange')
                return Response.json({ sessionToken: 'aps_synthetic', expiresAt: '2099-01-01T00:00:00Z', appSlot: { appSlug: 'demo-app' } });
            if (url.origin === 'https://api.elanous.ai' && url.pathname === '/v1/members/owner')
                return Response.json({ memberId: 'synthetic-owner' });
            if (url.origin === 'https://api.elanous.ai' && url.pathname === '/v1/member/keys')
                return Response.json({ id: '11111111-1111-4111-8111-111111111111', key: 'emk_syntheticOnly' }, { status: 201 });
            if (url.origin === 'https://api.elanous.ai' && url.pathname === '/v1/members/relay/enroll') {
                attempts++;
                const responseFault = faultSequence[attempts - 1] ?? fault;
                if (responseFault === '403' || responseFault === '500') return Response.json({}, { status: Number(responseFault) });
                const request = JSON.parse(String(init?.body));
                const attestation: ManagedHostRouteAttestationPayload = { schema: 'elanous-relay-host-enroll/v1', issuerId: 'synthetic', serverId: request.serverId,
                    hostSigningPublicKey: request.hostSigningPublicKey, ownerMemberId: 'synthetic-owner', user: 'newmember', app: 'demo',
                    nonce: 'synthetic-nonce-1234', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() };
                const issuerSignature = sign(null, managedHostAttestationMessage(attestation), issuer).toString('base64url');
                return Response.json({ attestation, issuerSignature: responseFault === 'signature' ? 'A'.repeat(86) : issuerSignature }, { status: 201 });
            }
            if (url.origin === 'https://relay.elanous.app' && url.pathname === '/v1/relay/host-enroll') {
                if (String(init?.body) === '{}') return Response.json({}, { status: 400 });
                const result = registry.enroll(JSON.parse(String(init?.body)), { trustedHostKeys: new Map() });
                return result.ok ? Response.json({ enrolled: true }, { status: 201 })
                    : Response.json({ error: result.code }, { status: result.status });
            }
            throw new Error(`Unexpected synthetic endpoint: ${url.origin}${url.pathname}`);
        }) as typeof fetch;
        return await body({
            root,
            async command(args) {
                const output: string[] = [], exits: number[] = [];
                const io = { log: (line: string) => output.push(line), error: (line: string) => output.push(line) };
                const program = new Command();
                registerMemberConnectCommands(program, { configDir: () => root, fetchImpl, output: io, exit: code => exits.push(code), sleep: async () => {} });
                registerMemberKeyTokenCommands(program, new Command('token'), { configDir: () => root, fetchImpl, output: io, exit: code => exits.push(code) });
                await program.parseAsync(args.map(arg => arg === '$HANDOFF' ? handoff : arg), { from: 'user' });
                return { output, exits };
            },
            setFault: value => { fault = value; }, attempts: () => attempts,
            registered: () => registry.getRouteForUser('newmember')?.ownerMemberId === 'synthetic-owner',
            connectionKept: () => {
                const relay = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).nexus.relay;
                return existsSync(tuiMemberSessionPath(root)) && readFileSync(relay.memberKeyFile, 'utf8').trim() === 'emk_syntheticOnly';
            },
        });
    } finally {
        if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
        rmSync(root, { recursive: true, force: true });
    }
}

const connect = ['member', 'connect', '--handoff-file', '$HANDOFF'];
const retry = ['member', 'relay-enroll'];
const later = '연결됐어요. 주소는 아직 준비되지 않았어요. 다시 시도: elanous member relay-enroll';

// The optional root exists only for the older direct unit tests. Kernel runs always supply universeRoot.
async function inUniverse<T>(root: string | undefined, work: (parent: string) => Promise<T>): Promise<T> {
    if (root) return work(root);
    const parent = mkdtempSync(join(tmpdir(), 'connect-scene-test-'));
    try { return await work(parent); } finally { rmSync(parent, { recursive: true, force: true }); }
}
export async function coreProof(root?: string) {
    return inUniverse(root, async parent => {
        await withComputer(parent, '500', async device => {
            assert.deepEqual(await device.command(connect), { output: [later], exits: [0] });
            assert.equal(device.connectionKept(), true);
            assert.equal(device.registered(), false);
            assert.equal(device.attempts(), 3);
            assert.deepEqual(await device.command(retry), { output: ['릴레이 등록을 마치지 못했습니다.'], exits: [1] });
            device.setFault('none');
            assert.deepEqual(await device.command(retry), { output: ['릴레이 등록을 마쳤습니다.'], exits: [] });
            assert.equal(device.registered(), true);
            assert.equal(device.connectionKept(), true);
        });
        await withComputer(parent, 'none', async device => {
            assert.deepEqual(await device.command(connect), { output: ['회원 앱 세션을 연결했습니다.'], exits: [0] });
            assert.equal(device.connectionKept(), true);
            assert.equal(device.registered(), true);
            assert.equal(device.attempts(), 2);
        }, ['500', 'none']);
        // Failure in the middle still releases its isolated directory and allows a second run.
        let removed = '';
        const previous = getElanousConfigDirOverride(), previousSource = getElanousConfigDirOverrideSource();
        await assert.rejects(withComputer(parent, '403', async device => { removed = device.root; await device.command(connect); throw new Error('synthetic interruption'); }), /synthetic interruption/);
        assert.equal(existsSync(removed), false);
        assert.equal(getElanousConfigDirOverride(), previous);
        assert.equal(getElanousConfigDirOverrideSource(), previousSource);
        await withComputer(parent, 'none', async device => {
            assert.deepEqual(await device.command(connect), { output: ['회원 앱 세션을 연결했습니다.'], exits: [0] });
            assert.equal(device.registered(), true);
        });
        return { ok: true as const };
    });
}
export async function edgeProof(root?: string) {
    return inUniverse(root, async parent => {
        await withComputer(parent, '403', async device => {
            assert.deepEqual(await device.command(connect), { output: ['연결됐어요. 주소는 아직 준비되지 않았어요. 핸들을 정했는지, 연결한 컴퓨터가 너무 많지 않은지 확인해 주세요. 다시 시도: elanous member relay-enroll'], exits: [0] });
            assert.equal(device.connectionKept(), true); assert.equal(device.registered(), false); assert.equal(device.attempts(), 1);
        });
        await withComputer(parent, 'signature', async device => {
            assert.deepEqual(await device.command(connect), { output: [later], exits: [0] });
            assert.equal(device.connectionKept(), true); assert.equal(device.registered(), false);
        });
        return { ok: true as const };
    });
}
const scene = (id: string, title: string, diff: string, proof: (root?: string) => Promise<{ ok: true }>): SimWorldScenario => ({ id, title, async run(ctx) {
    try { const result = await proof(ctx.universeRoot); ctx.recorder.event('connect-says-address-failed', { scene: id, ok: result.ok }); return result; }
    catch (error) { return { ok: false, diff: `${diff} ${error instanceof Error ? error.message : String(error)}` }; }
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [
    scene('CONNECT-SAYS-ADDRESS-FAILED-C1', 'A connected computer whose address is not ready says both and can try again', 'The address outage was not said, not retried or not recovered.', coreProof),
    scene('CONNECT-SAYS-ADDRESS-FAILED-E1', 'A refused or wrongly signed address keeps the connection and is still said', 'A refusal or a wrong lease was hidden or lost the connection.', edgeProof),
];
