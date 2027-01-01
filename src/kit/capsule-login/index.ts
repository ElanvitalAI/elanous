// SUBAGENT-WRITES-STAY-IN-CAPSULE: a helper's commands run without the host's GitHub login. The rule that reads a command sees only the words of that
// command; a script can hold anything. So the login itself is not inside: the environment names none, and the folders that keep one cannot be read.
// The process around the capsule keeps its login: it saves, pushes and opens the pull request, as before.
// 세 얼굴: 관측 = `capsule.login` closed / 판단 근거 = the places where gh, git and ssh keep a login / 수복과 인계 = the body commits, the fleet delivers
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { gitAt } from '../../git-fs/smart-run.js';

export interface ClosedLogin {
  /** Laid over the environment of every command of the body. */
  readonly env: Record<string, string>;
  /** Files and folders that the closed place hides. */
  readonly hidden: readonly string[];
}

const NAMES = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'SSH_AUTH_SOCK', 'GIT_ASKPASS', 'SSH_ASKPASS'];

/** A settings file that the environment names can hold a login under any key. The body gets a copy with the author and the trusted folders alone; the usual files stay in use. */
function ownSettings(empty: string, name: 'GIT_CONFIG_GLOBAL' | 'GIT_CONFIG_SYSTEM', env: NodeJS.ProcessEnv, usual: readonly string[]): Record<string, string> {
  const file = env[name];
  if (!file || file === '/dev/null' || usual.includes(resolve(file))) return {};
  const copy = join(empty, name.toLowerCase()), git = gitAt(empty);
  writeFileSync(copy, '');
  for (const key of ['user.name', 'user.email', 'safe.directory']) {
    const said = git(['config', '--file', file, '--includes', '-z', '--get-all', key]);
    if (said.status === 0) for (const value of said.stdout.split('\0').slice(0, -1)) git(['config', '--file', copy, '--add', key, value]);
  }
  return { [name]: copy };
}

/** `empty` = a folder of the body, for gh to find no login in. */
export function closedLogin(empty: string, env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): ClosedLogin {
  mkdirSync(empty, { recursive: true });
  // An empty helper clears the ones named before it, and what comes by the environment is read last.
  const count = Number(env.GIT_CONFIG_COUNT) || 0, helpers = ['credential.helper', 'credential.https://github.com.helper'];
  const config = env.XDG_CONFIG_HOME || join(home, '.config');
  const places = [env.GH_CONFIG_DIR, join(config, 'gh'), join(home, '.config/gh'), join(config, 'git/credentials'), join(home, '.config/git/credentials'),
    join(home, '.git-credentials'), join(home, '.netrc'), join(home, '.ssh'), join(home, 'Library/Keychains')];
  const hidden = [...new Set(places.filter((p): p is string => !!p && existsSync(p)).map(p => realpathSync(p)))];
  debug.log('capsule.login', 'closed', { hidden: hidden.length });
  return {
    hidden,
    env: {
      ...Object.fromEntries(NAMES.map(name => [name, ''])),
      // A plain `ssh`, not an empty text: git would start the empty text as a program. What is said here also goes before core.sshCommand of a settings file.
      GIT_SSH_COMMAND: 'ssh', GIT_SSH: '', GIT_CONFIG_PARAMETERS: '',
      ...ownSettings(empty, 'GIT_CONFIG_GLOBAL', env, [join(home, '.gitconfig'), join(config, 'git/config'), join(home, '.config/git/config')]),
      ...ownSettings(empty, 'GIT_CONFIG_SYSTEM', env, ['/etc/gitconfig', '/usr/local/etc/gitconfig', '/opt/homebrew/etc/gitconfig']),
      GH_CONFIG_DIR: empty, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: String(count + helpers.length),
      ...Object.fromEntries(helpers.flatMap((key, i) => [[`GIT_CONFIG_KEY_${count + i}`, key], [`GIT_CONFIG_VALUE_${count + i}`, '']])),
    },
  };
}

const within = (path: string, root: string): boolean => { const r = relative(root, path); return r === '' || !r.startsWith('..') && !isAbsolute(r); };
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** The file tools run in the process around the capsule, so they ask here. A search from above such a folder is refused too. */
export function loginPlaceReject(login: ClosedLogin | undefined, name: string, args: Record<string, unknown>, cwd: string): string | null {
  const asked = args.file_path ?? args.path;
  if (!login || typeof asked !== 'string') return null;
  const path = real(resolve(cwd, asked.replace(/^~(?=\/|$)/u, process.env.HOME || homedir()))), searches = name === 'Grep' || name === 'Glob' || name === 'AstGrep';
  const place = login.hidden.find(p => within(path, p) || searches && within(p, path));
  return place ? `workspace-tool-refused: ${name} may not look where this host keeps a login (${place})` : null;
}
