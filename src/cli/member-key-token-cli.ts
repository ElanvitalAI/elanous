import type { Command } from 'commander';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { fileOnlyOwnerReads } from '../platform/windows-credential-root.js';
import { syncParentDirectory } from '../platform/durable-dir.js';
import { createMemberStore, type IssuedMemberKey } from '../nexus/members/member-store.js';
import { memberDatabaseIsSet } from '../nexus/members/open-member-store.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { readTuiMemberSession, tuiMemberSessionPath } from '../tui/member-session-contract.js';

export function privateFile(path: string, host?: Parameters<typeof fileOnlyOwnerReads>[2]): string {
  const stat = lstatSync(path);
  if (!stat.isFile() || !fileOnlyOwnerReads(path, stat.mode, host)) throw new Error('key file must be a regular 0600 file');
  const value = readFileSync(path, 'utf8').trim();
  if (!/^emk_[A-Za-z0-9]{1,43}$/.test(value)) throw new Error('invalid member key file');
  return value;
}

export function issueToPrivateFile(path: string, issue: (deliver: (issued: IssuedMemberKey) => void) => IssuedMemberKey,
  sync: (fd: number, path: string) => void = (fd, path) => {
    fsyncSync(fd);
    syncParentDirectory(path);
  }): IssuedMemberKey {
  const fd = openSync(path, 'wx', 0o600);
  try {
    return issue(issued => {
      const line = `${issued.key}\n`;
      if (writeSync(fd, line) !== Buffer.byteLength(line)) throw new Error('member key file write incomplete');
      sync(fd, path);
    });
  } catch (error) { unlinkSync(path); throw error; }
  finally { closeSync(fd); }
}

/** These commands write the file on this machine. A server whose members live in the database would never see that key. */
function localMembers() {
  if (memberDatabaseIsSet()) throw new Error('members live in the member database here; make the key on the member page');
  return createMemberStore();
}

export function registerMemberKeyTokenCommands(program: Command, tokenCommand: Command, deps: {
  configDir?: () => string; fetchImpl?: typeof fetch;
  output?: Pick<Console, 'log' | 'error'>; exit?: (code: number) => void;
} = {}): void {
  const member = program.commands.find(command => command.name() === 'member')
    ?? program.command('member').description('Manage local Nexus member credentials');
  const key = member.command('key');
  member.command('relay-enroll').description('Enroll this connected computer; explicitly move its address with --takeover.')
    .option('--takeover', 'Move the address from another computer of the same member')
    .action(async (opts: {takeover?: boolean}) => {
      const io = deps.output ?? console;
      try {
        const { enrollConnectedMemberRelay } = await import('./member-connect-relay.js');
        await enrollConnectedMemberRelay({configDir:(deps.configDir ?? getElanousConfigDir)(),takeover:opts.takeover,fetchImpl:deps.fetchImpl});
        io.log('릴레이 등록을 마쳤습니다.');
      } catch (error) {
        io.error(error instanceof Error && error.message === '다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.' ? error.message : '릴레이 등록을 마치지 못했습니다.');
        (deps.exit ?? ((code:number) => {process.exitCode=code;}))(1);
      }
    });
  key.command('issue').description('Retry issuing a private relay key for the current verified member connection.')
    .allowExcessArguments(false)
    .action(async () => {
      const io = deps.output ?? console;
      const exit = deps.exit ?? ((code: number) => { process.exitCode = code; });
      try {
        const configDir = (deps.configDir ?? getElanousConfigDir)();
        const session = readTuiMemberSession(tuiMemberSessionPath(configDir));
        if (!session || session.nexusUrl !== 'https://api.elanous.ai') throw new Error();
        // Lazy import avoids a cycle with the existing private issuance writer.
        const { connectMemberRelay, relayAddressNotReadyMessage } = await import('./member-connect-relay.js');
        const relay = await connectMemberRelay({ configDir, sessionToken: session.sessionToken, fetchImpl: deps.fetchImpl ?? fetch });
        if (relay.addressConflict) { io.error('다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.'); exit(0); return; }
        if (relay.addressNotReady) { io.error(relayAddressNotReadyMessage(relay.addressNotReady)); exit(0); return; }
        io.log('릴레이 회원 키를 연결했습니다.'); exit(0);
      } catch {
        io.error('릴레이 키를 발급하지 못했습니다. 회원 연결을 확인한 뒤 다시 시도해 주세요.'); exit(1);
      }
    });
  key.command('create').requiredOption('--member-id <id>').requiredOption('--name <name>').requiredOption('--out <file>')
    .action((opts: { memberId: string; name: string; out: string }) => {
      const store = localMembers();
      try {
        const issued = issueToPrivateFile(opts.out, deliver => store.createMemberKey(opts.memberId, opts.name, undefined, deliver));
        console.log(JSON.stringify({ id: issued.id, name: issued.name, file: opts.out }));
      } finally { store.close(); }
    });
  key.command('list').requiredOption('--member-id <id>').action((opts: { memberId: string }) => {
    const store = localMembers();
    try { console.log(JSON.stringify(store.listMemberKeys(opts.memberId))); }
    finally { store.close(); }
  });
  key.command('revoke <id>').requiredOption('--member-id <id>').action((id: string, opts: { memberId: string }) => {
    const store = localMembers();
    try { if (!store.revokeMemberKey(opts.memberId, id)) throw new Error('member key not found'); console.log('revoked'); }
    finally { store.close(); }
  });
  key.command('rotate <id>').requiredOption('--member-id <id>').requiredOption('--out <file>')
    .action((id: string, opts: { memberId: string; out: string }) => {
      const store = localMembers();
      try {
        const issued = issueToPrivateFile(opts.out, deliver => store.rotateMemberKey(opts.memberId, id, undefined, deliver));
        console.log(JSON.stringify({ id: issued.id, file: opts.out }));
      } finally { store.close(); }
    });
  tokenCommand.command('mint').requiredOption('--scope <scopes>', 'Comma-separated entitlement scopes')
    .requiredOption('--key-file <file>').requiredOption('--endpoint <https-url>').requiredOption('--out <file>')
    .option('--audience <tailnet-ip>').option('--ttl-sec <seconds>')
    .action(async (opts: { scope: string; keyFile: string; endpoint: string; out: string; audience?: string; ttlSec?: string }) => {
      const url = new URL('/v1/tokens', opts.endpoint);
      if (url.protocol !== 'https:') throw new Error('token endpoint must use HTTPS');
      const scopes = opts.scope.split(',').map(value => value.trim());
      const ttlSec = opts.ttlSec === undefined ? undefined : Number(opts.ttlSec);
      const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${privateFile(opts.keyFile)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ scopes, ...(ttlSec === undefined ? {} : { ttlSec }), ...(opts.audience ? { audience: opts.audience } : {}) }) });
      if (response.status !== 201) throw new Error(`token mint failed (${response.status})`);
      const body = await response.json() as { token?: string; expiresAt?: string };
      if (!body.token || !/^emt_[A-Za-z0-9]{1,43}$/.test(body.token)) throw new Error('invalid token response');
      writeFileSync(opts.out, `${body.token}\n`, { mode: 0o600, flag: 'wx' });
      console.log(JSON.stringify({ file: opts.out, expiresAt: body.expiresAt }));
    });
}
