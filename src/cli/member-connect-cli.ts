import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from 'commander';
import { fileOnlyOwnerReads } from '../platform/windows-credential-root.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { agreeToPrivacy, memberConsentWanted, MemberConsentError, PRIVACY_URL } from './member-consent.js';
import { relayAddressNotReadyMessage } from './member-connect-relay.js';
import { connectApprovedMemberSession, disconnectMemberSession, MemberSessionOccupiedError } from './member-connect.js';
import { MemberConnectStageError, startApprovedMemberConnect, type MemberConnectHost } from './member-connect-start.js';

function readApprovedHandoff(path: string, host?: MemberConnectHost): { code: string; state: string; codeVerifier: string } {
  if (lstatSync(path).isSymbolicLink()) throw new Error(); // Windows has no O_NOFOLLOW
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || !fileOnlyOwnerReads(path, stat.mode, host) ||
        (process.getuid && stat.uid !== process.getuid()) || stat.size < 1 || stat.size > 4096) throw new Error();
    const bytes = Buffer.alloc(4097);
    const count = readSync(fd, bytes, 0, bytes.length, 0);
    if (count < 1 || count > 4096) throw new Error();
    const value: unknown = JSON.parse(bytes.subarray(0, count).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    const item = value as Record<string, unknown>;
    if (Object.keys(item).length !== 3 || Object.keys(item).some(key => !['code', 'state', 'codeVerifier'].includes(key)) ||
        ['code', 'state', 'codeVerifier'].some(key => typeof item[key] !== 'string' || !item[key] || (item[key] as string).length > 128)) throw new Error();
    return item as { code: string; state: string; codeVerifier: string };
  } finally { closeSync(fd); }
}

/** The sign-in the app holds: handed over standard input, or the private file `secret backup session save` keeps. Empty when there is none. */
async function appSession(stdin: boolean): Promise<string> {
  if (stdin) return process.stdin.isTTY ? '' : (await import('../platform/read-bounded-fd.js')).readBoundedFd(0, 4096).toString().trim();
  const file = join((await import('../autopilot/state-paths.js')).elanousStateRoot(), 'secret-backup', 'member.session');
  return existsSync(file) ? (await import('./private-file.js')).privateText(file).trim() : '';
}

async function askOnTerminal(privacy: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const line = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const said = await line.question(`이 컴퓨터를 연결하면 이름, 운영체제, 앱 버전, 마지막 연결 시각을 회원 서버에 저장합니다.\n`
      + `새 개인정보처리방침(${privacy}): ${PRIVACY_URL}\n동의하고 연결할까요? [y/N] `);
    return /^(y|yes|네|예)$/i.test(said.trim());
  } finally { line.close(); }
}

const GENERIC_CONNECT_FAILURE = '회원 연결을 완료하지 못했습니다. 승인된 private handoff와 기존 연결을 확인해 주세요.';

function memberConnectDiagnostic(error: unknown): string {
  // Built locally from the app slug and minutes only; it never carries a token or server body.
  if (error instanceof MemberSessionOccupiedError) return error.message;
  if (!(error instanceof MemberConnectStageError)) {
    if (!(error instanceof Error)) return GENERIC_CONNECT_FAILURE;
    // The SDK currently uses plain Error. Recognize only these exact local
    // literals; never print an unknown exception message or server body.
    switch (error.message) {
      case '회원 서비스가 설정되지 않았습니다. 설치 관리자에게 설정을 요청해 주세요.':
        return '회원 서비스가 설정되지 않았습니다. 설치 관리자에게 설정을 요청해 주세요.';
      case '회원 서비스를 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.':
        return '회원 서비스를 사용할 수 없습니다. 잠시 후 다시 연결해 주세요.';
      case '회원 연결을 확인하지 못했습니다. 다시 로그인해 주세요.':
        return '회원 연결 응답을 확인하지 못했습니다. 네트워크를 확인하고 다시 로그인해 주세요.';
      case '회원 연결이 만료되었거나 거부되었습니다. 다시 로그인해 주세요.':
        return '회원 연결 승인이 만료되었거나 거부되었습니다. 다시 로그인하고 연결해 주세요.';
      case '회원 소유자를 확인하지 못했습니다. 다시 로그인해 주세요.':
      case '회원 소유자 응답이 올바르지 않습니다.':
        return '회원 소유자를 확인하지 못했습니다. 같은 계정으로 다시 로그인한 뒤 연결해 주세요.';
      case '이미 회원 연결이 있습니다. 기존 연결을 먼저 확인해 주세요.':
        return '이미 회원 연결이 있습니다. 기존 연결을 먼저 확인해 주세요.';
      case '회원 연결을 안전하게 저장하지 못했습니다.':
        return '회원 연결을 저장하지 못했습니다. 저장 경로와 권한을 확인한 뒤 다시 연결해 주세요.';
      default: return GENERIC_CONNECT_FAILURE;
    }
  }
  switch (error.code) {
    case 'start-unavailable': return '회원 연결 요청을 시작하지 못했습니다. 네트워크와 회원 서비스 상태를 확인한 뒤 다시 시도해 주세요.';
    case 'poll-unavailable': return '회원 승인 상태를 확인하지 못했습니다. 네트워크와 회원 서비스 상태를 확인한 뒤 다시 연결해 주세요.';
    case 'approval-refused': return '회원 연결 승인이 거부되었습니다. 같은 계정으로 브라우저에 로그인한 뒤 다시 연결해 주세요.';
    case 'approval-expired': return '회원 연결 승인이 만료되었습니다. 연결 명령을 다시 실행하고 새 주소에서 승인해 주세요.';
    case 'approval-invalid': return '회원 연결 승인 응답을 확인하지 못했습니다. 연결 명령을 다시 실행해 주세요.';
    default: return GENERIC_CONNECT_FAILURE;
  }
}

/** A real consumer for an approved callback file; this command does not initiate or fake app approval. */
export function registerMemberConnectCommands(program: Command, deps: {
  configDir?: () => string;
  fetchImpl?: typeof fetch;
  output?: { log(message: string): void; error(message: string): void };
  exit?: (code: number) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Which system's rules keep the files private (tests). */
  host?: MemberConnectHost;
  /** Asks on the terminal; a run without one (a script) is told what to do instead. */
  askPrivacy?: (privacy: string) => Promise<boolean>;
} = {}): void {
  const io = deps.output ?? console;
  const exit = deps.exit ?? (code => { process.exitCode = code; });
  const member = program.commands.find(command => command.name() === 'member')
    ?? program.command('member').description('Manage member credentials and approved app-session handoffs.');
  const connect = member.command('connect').description('Start browser approval, or consume an existing private PKCE handoff.')
    .option('--handoff-file <path>', 'Owner-only 0600 callback file with code, state and codeVerifier')
    .allowExcessArguments(false);
  // The app's button: its own sign-in, no browser. Machine words only; the app says them in the person's language.
  const computer = member.command('computer').description('Connect this computer with the sign-in the Elanous app already has.');
  for (const [name, about] of [['status', 'Say whether this computer answers at your address.'],
    ['connect', 'Connect this computer to your address.'], ['disconnect', 'Take this computer off your address.']] as const) {
    computer.command(name).description(about).option('--json')
      .option('--session-stdin', 'Read the app sign-in from standard input instead of the saved private file').allowExcessArguments(false)
      .action(async (value: { json?: boolean; sessionStdin?: boolean }) => {
        const work = await import('./member-computer.js');
        try {
          const run = { status: work.memberComputerStatus, connect: work.connectMemberComputer, disconnect: work.disconnectMemberComputer }[name];
          const now = await run({ configDir: (deps.configDir ?? getElanousConfigDir)(), session: await appSession(value.sessionStdin === true),
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}) });
          io.log(value.json ? JSON.stringify({ ok: true, ...now }) : [now.state, now.address].filter(Boolean).join(' '));
          exit(0);
        } catch (error) {
          const code = error instanceof work.MemberComputerError ? error.code : 'FAILED';
          if (value.json) io.log(JSON.stringify({ ok: false, code })); else io.error(code);
          exit(1);
        }
      });
  }
  const askPrivacy = deps.askPrivacy ?? (process.stdin.isTTY && process.stdout.isTTY ? askOnTerminal : undefined);
  // A published page. The app uses the functions; these are for a terminal and for scenes.
  const site = member.command('site').description('Publish a folder as a page that opens while this computer is off.');
  const siteWork = (command: Command, run: (work: typeof import('./member-site.js'), input: { configDir: string; session: string; fetchImpl?: typeof fetch }, args: string[]) => Promise<object>) =>
    command.option('--json').option('--session-stdin', 'Read the app sign-in from standard input instead of the saved private file').allowExcessArguments(false)
      .action(async (...given: unknown[]) => {
        const value = given.at(-2) as { json?: boolean; sessionStdin?: boolean }, work = await import('./member-site.js');
        try {
          const done = await run(work, { configDir: (deps.configDir ?? getElanousConfigDir)(), session: await appSession(value.sessionStdin === true), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) },
            given.slice(0, -2).filter((item): item is string => typeof item === 'string'));
          io.log(value.json ? JSON.stringify({ ok: true, ...done }) : JSON.stringify(done, null, 2));
          exit(0);
        } catch (error) {
          const refused = error instanceof work.MemberSiteError ? { code: error.code, ...(error.file ? { file: error.file } : {}), ...(error.waiting === undefined ? {} : { waiting: error.waiting }) } : { code: 'failed' };
          const line = refused.code === work.PARTS_NEXT_VERSION ? work.PARTS_NEXT_VERSION_LINE : undefined;
          if (value.json) io.log(JSON.stringify({ ok: false, ...refused, ...(line ? { message: line } : {}) })); else io.error(line ?? [refused.code, 'file' in refused ? refused.file : ''].filter(Boolean).join(' '));
          exit(1);
        }
      });
  const publish = site.command('publish <folder> <name>').description('Put a folder up. The same name again makes a new version.')
    .option('--take-over', 'Receive on this computer even when messages wait that only the other computer can open');
  siteWork(publish, (work, input, [folder, name]) => work.publishMemberSite({ ...input, folder: folder!, name: name!, takeOver: publish.opts<{ takeOver?: boolean }>().takeOver === true, ...(askPrivacy ? { askPrivacy } : {}) }));
  siteWork(site.command('list').description('Your pages, their versions and how many messages wait.'), async (work, input) => ({ sites: await work.listMemberSites(input) }));
  siteWork(site.command('rollback <name> [version]').description('Show the version before, or the one you name.'), (work, input, [name, version]) => {
    if (version !== undefined && !/^[1-9]\d{0,8}$/.test(version)) throw new work.MemberSiteError('bad-version');
    return work.rollbackMemberSite(input, name!, version === undefined ? undefined : Number(version));
  });
  for (const [act, about] of [['hide', 'Close a page without deleting it.'], ['delete', 'Delete a page. It can come back for a week.'], ['restore', 'Open a hidden or deleted page again.']] as const)
    siteWork(site.command(`${act} <name>`).description(about), async (work, input, [name]) => ({ done: await work.changeMemberSite(input, name!, act) }));
  const consent = member.command('consent').description('The new privacy policy: whether you are still to be asked, and your answer.');
  const session = '--session-stdin', from = 'Read the app sign-in from standard input instead of the saved private file';
  const answer = async (value: { json?: boolean; sessionStdin?: boolean }, work: (session: string) => Promise<Record<string, unknown>>) => {
    try {
      const now = await work(await appSession(value.sessionStdin === true));
      io.log(value.json ? JSON.stringify({ ok: true, ...now }) : JSON.stringify(now));
      exit(0);
    } catch (error) {
      const code = error instanceof MemberConsentError ? error.code : 'FAILED';
      if (value.json) io.log(JSON.stringify({ ok: false, code })); else io.error(code);
      exit(1);
    }
  };
  const net = deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {};
  consent.command('status').description('The date of the policy to show, or null when there is nothing to ask.').option('--json').option(session, from).allowExcessArguments(false)
    .action((value: { json?: boolean; sessionStdin?: boolean }) => answer(value, async session => ({ privacy: await memberConsentWanted({ session, ...net }) })));
  consent.command('accept').description('Record that the person agreed to the policy of this date.').requiredOption('--privacy <date>', 'The date that was shown')
    .option('--json').option(session, from).allowExcessArguments(false)
    .action((value: { privacy: string; json?: boolean; sessionStdin?: boolean }) => answer(value, async session => { await agreeToPrivacy({ session, privacy: value.privacy, ...net }); return { privacy: null }; }));
  connect.error = (_message, options) => program.error('회원 연결 명령이 올바르지 않습니다.', options);
  connect.action(async (options: { handoffFile: string }) => {
    try {
      const configDir = (deps.configDir ?? getElanousConfigDir)();
      let addressNote: string | undefined;
      const consumeHandoff = async (path: string) => {
        const approved = readApprovedHandoff(path, deps.host);
        const connected = await connectApprovedMemberSession({ ...approved, nexusUrl: 'https://api.elanous.ai',
          configDir, ...(deps.host ? { host: deps.host } : {}), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}), ...(deps.sleep ? { sleep: deps.sleep } : {}),
          ...(askPrivacy ? { askPrivacy } : {}) });
        if (connected.privacyWanted) addressNote = `로그인은 됐지만 이 컴퓨터는 연결하지 않았습니다. 새 개인정보처리방침(${PRIVACY_URL})에 동의해야 연결할 수 있습니다. `
          + '다시 시도: elanous member disconnect 뒤 elanous member connect';
        if (connected.relayAddressNotReady) addressNote = relayAddressNotReadyMessage(connected.relayAddressNotReady);
        if (connected.relayAddressConflict) io.error('다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.');
        if (connected.relayKeyUnavailable) io.error('회원 연결은 완료했지만 relay 키가 없습니다. 나중에 elanous member key issue로 다시 발급해 주세요.');
      };
      if (options.handoffFile) await consumeHandoff(options.handoffFile);
      else await startApprovedMemberConnect({ configDir, consumeHandoff, ...(deps.host ? { host: deps.host } : {}), output: line => io.log(line),
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.now ? { now: deps.now } : {}) });
      // Two facts, two words: a connected computer whose address does not answer yet is never just «connected».
      if (addressNote) io.error(addressNote);
      else io.log('회원 앱 세션을 연결했습니다.');
      exit(0);
    } catch (error) { io.error(memberConnectDiagnostic(error)); exit(1); }
  });
  // APP-BUILD-SESSION-REFRESH: the explicit way out of a still-valid but too-short (or other-app) session.
  member.command('disconnect').description('Remove this machine\'s private member app session so a new connect can follow.')
    .allowExcessArguments(false)
    .action(() => {
      try {
        const result = disconnectMemberSession((deps.configDir ?? getElanousConfigDir)(), deps.now?.() ?? Date.now());
        io.log(result.removed
          ? `회원 앱 세션 연결을 해제했습니다${result.appSlug ? ` (앱 ${result.appSlug})` : ''}. elanous member connect 로 다시 연결해 주세요.`
          : '해제할 회원 앱 세션이 없습니다.');
        exit(0);
      } catch (error) {
        io.error(error instanceof Error && error.message.startsWith('회원 연결') ? error.message : '회원 연결을 해제하지 못했습니다.');
        exit(1);
      }
    });
}
