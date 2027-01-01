/** `eln design sync`: the documents of this computer against the member's space, with the sign-in the app gives or the one saved here,
 *  or (`--with`) against another computer of the same person. */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import policy from '../../graphs/policies/design-sync.yaml';
import { syncDesign, syncedDesignFolders, type DesignSyncAnswer, type DesignSyncCall } from '../design/design-sync.js';
import { answerTheLine, meetingPlace, throughTheLine, togetherDir } from '../design/design-together.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { ownDesignFolder } from '../nexus/api/design-boards.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { talkOverSsh } from './over-ssh.js';
import { memberBaseUrl } from './secret-backup-cli.js';
import { privateText } from './secret-backup-service.js';

export const ownDesignRoot = (): string => ownDesignFolder({ repoRoot: null, repoSource: null }, homedir()).repoRoot!;

export function savedMemberSession(): string | null {
  const file = join(elanousStateRoot(), 'secret-backup', 'member.session');
  return existsSync(file) ? privateText(file).trim() || null : null;
}

/** How a sign-in is shown to the member server: the app's own one as a bearer, the browser's as its cookie. The server refuses an app sign-in in the cookie. */
export const memberSignInHeader = (session: string): Record<string, string> =>
  session.startsWith('eds_') ? { authorization: `Bearer ${session}` } : { cookie: `__Host-elanous_member_session=${encodeURIComponent(session)}` };

export function runDesignSync({ into, session }: { readonly into: string; readonly session: string }, fetchImpl: typeof fetch = fetch): Promise<DesignSyncAnswer> {
  const stateDir = effectiveInstanceRoot(), base = memberBaseUrl({}, process.env);
  const who = memberSignInHeader(session);
  return syncDesign({
    into, stateDir, folders: [ownDesignRoot(), ...syncedDesignFolders(stateDir)],
    call: (method, path, init) => fetchImpl(new URL(path, base), { method, headers: { ...init?.headers, ...who }, ...(init?.body ? { body: init.body } : {}), redirect: 'error', signal: AbortSignal.timeout(policy.request_timeout_ms) }),
  });
}

const lookTogether = (into: string, call: DesignSyncCall): Promise<DesignSyncAnswer> => {
  const stateDir = effectiveInstanceRoot(), together = togetherDir(stateDir);
  return syncDesign({ ownComputers: true, into, stateDir: together, folders: [ownDesignRoot(), ...syncedDesignFolders(stateDir), ...syncedDesignFolders(together)], call });
};

export interface DesignTogetherAnswer { readonly here: DesignSyncAnswer; readonly there: DesignSyncAnswer }
/** My documents to the meeting place, the other computer against it over ssh, and what it brought back to me. */
export async function syncDesignWith(computer: string, into: string): Promise<DesignTogetherAnswer> {
  const place = meetingPlace(join(togetherDir(effectiveInstanceRoot()), 'place')), first = await lookTogether(into, place);
  if (first.state !== 'synced') return { here: first, there: { state: first.state, sent: 0, received: 0, kept: [] } };
  const child = talkOverSsh(computer, 'eln design sync --with-line', policy.cli_timeout_ms);
  const why: Buffer[] = [];
  child.stderr.on('data', (part: Buffer) => why.push(part));
  child.stdin.on('error', () => { /* it hung up: the answer below says so */ });
  const ended = new Promise<void>(done => { child.once('error', () => done()); child.once('close', () => done()); });
  const there = await answerTheLine(child.stdout, child.stdin, place);
  await ended;
  if (!there) {
    const said = Buffer.concat(why).toString('utf8').trim();
    throw new Error(/unknown option/iu.test(said) ? `${computer} has an older Elanous: update it first` : `${computer} did not answer${said ? `: ${said.split('\n').at(-1)!.slice(0, 200)}` : ''}`);
  }
  const back = await lookTogether(into, place);
  return { here: { ...back, sent: first.sent + back.sent, received: first.received + back.received, kept: [...first.kept, ...back.kept] }, there };
}

/** The other end of `syncDesignWith`, started by it over ssh. */
export async function syncDesignThroughLine(into: string): Promise<void> {
  const { call, done } = throughTheLine(process.stdin, process.stdout);
  done(await lookTogether(into, call));
}
