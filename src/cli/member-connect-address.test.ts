import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { enrollmentPolicy } from '../relay/enrollment-policy.js';
import { registerMemberConnectCommands } from './member-connect-cli.js';

/** The real command with a member service and a relay that answer enrollment as told, one answer per try. */
async function connect(answers: readonly number[], signed = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'connect-address-')));
  const previous = getElanousConfigDirOverride(); const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  const output: string[] = []; const exits: number[] = []; const waits: number[] = []; let tries = 0;
  try {
    const file = join(root, 'approved.json');
    writeFileSync(file, JSON.stringify({ code: 'synthetic', state: 'synthetic', codeVerifier: 'synthetic' }), { mode: 0o600 });
    const program = new Command();
    registerMemberConnectCommands(program, { configDir: () => root, exit: code => exits.push(code),
      output: { log: line => output.push(line), error: line => output.push(line) }, sleep: async ms => { waits.push(ms); },
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/exchange')) return Response.json({ sessionToken: 'aps_synthetic', expiresAt: '2099-01-01T00:00:00Z', appSlot: { appSlug: 'demo-app' } });
        if (url.includes('/v1/members/owner')) return Response.json({ memberId: 'synthetic-owner' });
        if (url.endsWith('/v1/member/keys')) return Response.json({ id: '11111111-1111-4111-8111-111111111111', key: 'emk_syntheticOnly' }, { status: 201 });
        if (url.endsWith('/v1/members/relay/enroll')) {
          const status = answers[Math.min(tries++, answers.length - 1)]!;
          if (status !== 201) return Response.json({ error: 'server-words-stay-private' }, { status });
          const body = JSON.parse(String(init?.body));
          return Response.json({ attestation: { schema: 'elanous-relay-host-enroll/v1', issuerId: 'issuer', serverId: body.serverId,
            hostSigningPublicKey: body.hostSigningPublicKey, ownerMemberId: 'synthetic-owner', user: 'newmember', nonce: 'n',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() }, issuerSignature: 'signed' }, { status: 201 });
        }
        if (String(init?.body) === '{}') return Response.json({ error: 'invalid-request' }, { status: 400 });
        return signed ? new Response(null, { status: 201 }) : Response.json({ error: 'invalid-signature' }, { status: 401 });
      }) as typeof fetch });
    await program.parseAsync(['member', 'connect', '--handoff-file', file], { from: 'user' });
    const relay = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).nexus.relay;
    return { text: output.join('\n'), exits, waits, tries, keptKey: readFileSync(relay.memberKeyFile, 'utf8').trim() };
  } finally { if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
}
const notReady = '연결됐어요. 주소는 아직 준비되지 않았어요.';

test('a server that is down for one try is asked again by itself and then the computer is simply connected', async () => {
  const run = await connect([503, 201]);
  expect(run.text).toBe('회원 앱 세션을 연결했습니다.');
  expect(run).toMatchObject({ exits: [0], tries: 2, waits: [enrollmentPolicy.connectAddressRetryMs] });
});

test('a server that stays down keeps the connection and says the address is not ready and how to try again', async () => {
  const run = await connect([500]);
  expect(run.text).toBe(`${notReady} 다시 시도: elanous member relay-enroll`);
  expect(run).toMatchObject({ exits: [0], tries: enrollmentPolicy.connectAddressTries, keptKey: 'emk_syntheticOnly' });
});

test.each([403, 409])('a refusal (%p) is not asked again and says what to look at', async status => {
  const run = await connect([status]);
  expect(run.text).toContain(notReady);
  expect(run.text).toContain('핸들을 정했는지, 연결한 컴퓨터가 너무 많지 않은지');
  expect(run.text).not.toContain('server-words-stay-private');
  expect(run).toMatchObject({ exits: [0], tries: 1, waits: [], keptKey: 'emk_syntheticOnly' });
});

test('a lease the relay does not accept is never shown as only connected', async () => {
  const run = await connect([201], false);
  expect(run.text).toBe(`${notReady} 다시 시도: elanous member relay-enroll`);
  expect(run).toMatchObject({ exits: [0], keptKey: 'emk_syntheticOnly' });
});
