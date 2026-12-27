// BROWSER-SECRET-INJECT · `elanous secret site <host> [--check]` — fake vault; values only to a pipe. Literals (rule 11).
import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTestCli } from '../../test/helpers/cli';
import { registerSecretSiteCommand } from './secret-site-cli.js';
import { readVaultOwner } from './vault-owner.js';
import { credentialIds, siteAccountTag } from '../browser-shared/site-credentials.js';

// 출처: synthetic test values — never a real credential
const VAULT: Record<string, string> = { 'site:login.test:username': 'synthetic-user', 'site:login.test:password': 'synthetic-pass-123' };

async function run(args: string[], tty = false) {
  const lines: string[] = [];
  const errors: string[] = [];
  const reads: string[] = [];
  let code: number | undefined;
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => tty,
    initializeBackend: () => undefined,
    getSecret: async (id) => { reads.push(id); return VAULT[id]; },
    listSecrets: async () => Object.keys(VAULT),
    output: { log: (l) => lines.push(l), error: (l) => errors.push(l) },
    setExitCode: (c) => { code = c; },
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', ...args]);
  return { lines, errors, reads, code };
}

test('--check reports presence without reading a value', async () => {
  const out = await run(['Login.Test', '--check']);
  expect(out.lines).toEqual(['{"username":true,"password":true}']);
  expect(out.reads).toEqual([]);
  expect(out.code).toBe(0);
  expect((await run(['other.test', '--check'])).lines).toEqual(['{"username":false,"password":false}']);
});

test('account-scoped site questions take the account only from stdin and use tagged ids', async () => {
  const rows = new Map(Object.entries(VAULT));
  const input = JSON.stringify({ account: ' Alice ' });
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {},
    readInput: async () => input,
    getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()],
    output: { log: line => lines.push(line), error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--check', '--account-stdin']);
  expect(lines).toEqual(['{"username":false,"password":false}']);
  const accountIds = credentialIds('login.test', { idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] }, 'alice');
  expect(accountIds.username).toBe(`site:login.test:username-${siteAccountTag('login.test', 'alice')}`);
  expect(accountIds.username).not.toContain('alice');
});

test('a tagged save accepts the account envelope and never writes the untagged pair', async () => {
  const rows = new Map<string, string>();
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, readInput: async () => JSON.stringify({ account: 'alice', username: 'alice', password: 'synthetic-password' }),
    getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()],
    importSecrets: async batch => { for (const [id, value] of Object.entries(batch)) rows.set(id, value); return { imported: true, conflicts: [], changedSinceConfirmation: false }; },
    output: { log: line => lines.push(line), error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--save-stdin', '--account-stdin']);
  const ids = credentialIds('login.test', { idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] }, 'alice');
  expect(rows.has(ids.username)).toBe(true);
  expect(rows.has(ids.password)).toBe(true);
  expect(rows.has('site:login.test:username')).toBe(false);
});

test('an old untagged pair is read only for the account named by its username', async () => {
  const rows = new Map(Object.entries({ 'site:login.test:username': 'alice', 'site:login.test:password': 'synthetic-old-password' }));
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, readInput: async () => JSON.stringify({ account: 'ALICE' }),
    getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()], output: { log: line => lines.push(line), error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--account-stdin']);
  expect(lines).toEqual(['{"username":"alice","password":"synthetic-old-password"}']);
});

test('a no-account save updates the matching legacy pair and tags a different account', async () => {
  const rows = new Map<string, string>([['site:login.test:username', 'alice'], ['site:login.test:password', 'synthetic-old']]);
  const save = async (input: string) => {
    const program = new Command().exitOverride();
    registerSecretSiteCommand(program.command('secret'), {
      isStdoutTTY: () => false, initializeBackend: () => {}, readInput: async () => input,
      getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()],
      importSecrets: async batch => { for (const [id, value] of Object.entries(batch)) rows.set(id, value); return { imported: true, conflicts: [], changedSinceConfirmation: false }; },
      output: { log: () => {}, error: () => {} }, setExitCode: () => {},
    });
    await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--save-stdin']);
  };
  await save(JSON.stringify({ username: 'ALICE', password: 'synthetic-updated' }));
  expect(rows.get('site:login.test:password')).toBe('synthetic-updated');
  const afterLegacy = JSON.stringify([...rows.entries()].sort());
  await save(JSON.stringify({ username: 'bob', password: 'synthetic-bob' }));
  const bob = credentialIds('login.test', { idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] }, 'bob');
  expect(rows.get(bob.username)).toBe('bob');
  expect(rows.get(bob.password)).toBe('synthetic-bob');
  expect(rows.get('site:login.test:username')).toBe('ALICE');
  expect(JSON.stringify([...rows.entries()].filter(([id]) => id !== bob.username && id !== bob.password).sort())).toBe(afterLegacy);
});

test('when legacy and tagged copies are both present, one save updates both copies', async () => {
  const rules = { idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] as string[] };
  const tagged = credentialIds('login.test', rules, 'alice');
  const rows = new Map<string, string>([['site:login.test:username', 'alice'], ['site:login.test:password', 'synthetic-legacy'], [tagged.username, 'alice'], [tagged.password, 'synthetic-tagged']]);
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, readInput: async () => JSON.stringify({ account: 'alice', username: 'alice', password: 'synthetic-updated' }),
    getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()],
    importSecrets: async batch => { for (const [id, value] of Object.entries(batch)) rows.set(id, value); return { imported: true, conflicts: [], changedSinceConfirmation: false }; },
    output: { log: () => {}, error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--save-stdin', '--account-stdin']);
  expect(rows.get('site:login.test:password')).toBe('synthetic-updated');
  expect(rows.get(tagged.password)).toBe('synthetic-updated');
});

test('a password-only save cannot replace any existing site pair', async () => {
  const rows = new Map<string, string>([['site:login.test:username', 'alice']]);
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, readInput: async () => JSON.stringify({ password: 'synthetic-new' }),
    getSecret: async id => rows.get(id), listSecrets: async () => [...rows.keys()],
    importSecrets: async () => { throw new Error('must not write'); }, output: { log: () => {}, error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--save-stdin']);
  expect(rows.get('site:login.test:username')).toBe('alice');
});

test('--list returns only account names whose username and password pair is complete', async () => {
  const rules = { idPrefix: 'site:', usernameSuffix: ':username', passwordSuffix: ':password', httpHosts: [] as string[] };
  const alice = credentialIds('login.test', rules, 'alice');
  const rows = new Map<string, string>([[alice.username, 'alice'], [alice.password, 'synthetic-alice'], ['site:login.test:username-badbadbadbadbadb', 'partial']]);
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, listSecrets: async () => [...rows.keys()], getSecret: async id => rows.get(id),
    output: { log: line => lines.push(line), error: () => {} }, setExitCode: () => {},
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--list']);
  expect(lines).toEqual(['{"accounts":["alice"]}']);
});

test('to a pipe: the two values as one JSON line', async () => {
  const out = await run(['login.test']);
  expect(out.lines).toEqual(['{"username":"synthetic-user","password":"synthetic-pass-123"}']);
  expect(out.reads).toEqual(['site:login.test:username', 'site:login.test:password']);
});

test('to a terminal: refused, nothing read', async () => {
  const out = await run(['login.test'], true);
  expect(out.code).toBe(1);
  expect(out.lines).toEqual([]);
  expect(out.reads).toEqual([]);
  expect(out.errors).toEqual(['secret site refuses terminal output; it is read by the desktop app through a pipe']);
});

test('an invalid host is refused before the vault', async () => {
  const out = await run(['../etc']);
  expect(out.code).toBe(2);
  expect(out.reads).toEqual([]);
});

test('real save command rejects bad piped input without exposing its contents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'secret-save-cli-'));
  const marker = 'synthetic-private-marker';
  try {
    for (const [input, extra] of [
      [JSON.stringify({ username: marker, password: '' }), []],
      [JSON.stringify({ password: marker, unexpected: marker }), []],
      [JSON.stringify({ password: marker.repeat(4096) }), []],
      [JSON.stringify({ username: marker, password: marker }), ['--check']],
    ] as const) {
      const args = ['secret', 'site', 'login.test', '--save-stdin', ...extra];
      const { stdout, stderr, exitCode: code } = await runTestCli(args, { mode: 'spawn', allowPaths: [['secret']], stateRoot: root, configRoot: root, stdinText: input });
      expect(code).not.toBe(0);
      expect(stdout).toBe('');
      expect(stderr).not.toContain(marker);
      expect(JSON.stringify(args)).not.toContain(marker);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('protected field command refuses terminals, malformed input, and backend failures without exposing values', async () => {
  async function invoke(input: string, options: { stdinTTY?: boolean; stdoutTTY?: boolean; save?: boolean; fail?: boolean } = {}) {
    const lines: string[] = [], errors: string[] = [];
    const rows: unknown[] = [];
    let code = -1, touched = false;
    const program = new Command().exitOverride();
    registerSecretSiteCommand(program.command('secret'), {
      initializeBackend: () => {}, isStdinTTY: () => !!options.stdinTTY, isStdoutTTY: () => !!options.stdoutTTY,
      readInput: async () => input,
      recordUse: row => { rows.push(row); },
      fieldStore: async () => ({
        getSecretAsync: async () => { touched = true; if (options.fail) throw new Error(input); return 'synthetic-value'; },
        setSecretAsync: async () => { touched = true; if (options.fail) throw new Error(input); },
      }),
      output: { log: line => lines.push(line), error: line => errors.push(line) },
      setExitCode: value => { code = value; },
    });
    await program.parseAsync(['node', 'elanous', 'secret', 'browser-field', 'site:login.test:token', ...(options.save ? ['--save-stdin'] : [])]);
    return { lines, errors, code, touched, rows };
  }
  const payload = JSON.stringify({ value: 'synthetic-value' });
  expect((await invoke(payload, { save: true })).lines).toEqual(['{"saved":true}']);
  const read = await invoke(payload);
  expect(read.lines).toEqual(['{"value":"synthetic-value"}']);
  expect(read.rows).toEqual([{ service: 'login.test', name: 'site:login.test:token', operation: 'read', actor: 'secret browser-field' }]);
  for (const [input, options] of [[payload, { save: true, stdinTTY: true }], [payload, { stdoutTTY: true }],
    [payload, { save: true, fail: true }], ['{}', { save: true }],
    [JSON.stringify({ value: 'synthetic-value', extra: 1 }), { save: true }],
    [JSON.stringify({ value: 'x'.repeat(65536) }), { save: true }]] as const) {
    const result = await invoke(input, options);
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([]);
    expect(result.errors).toEqual(['secret browser-field failed']);
    if (!('fail' in options)) expect({ touched: result.touched, rows: result.rows }).toEqual({ touched: false, rows: [] });
  }
});

test('my-info command reports names and presence only; even a pipe cannot read or save its value', async () => {
  for (const flags of [[], ['--save-stdin'], ['--check'], ['--check', '--save-stdin']]) {
    const program = new Command();
    const secret = program.command('secret');
    const lines: string[] = [], errors: string[] = [];
    let touched = false, code = 0;
    registerSecretSiteCommand(secret, {
      initializeBackend() {}, isStdoutTTY: () => false, isStdinTTY: () => false,
      readInput: async () => { touched = true; return '{"value":"synthetic-private"}'; },
      getSecret: async () => { touched = true; return 'synthetic-private'; },
      listSecrets: async () => { touched = true; throw Error('cloud backend must not be called'); },
      myInfoPresence: () => ({ name: 'my-info:personal', exists: true, fields: { 'contact.phone': true } }),
      fieldStore: async () => { touched = true; throw Error('synthetic-private'); },
      output: { log: line => lines.push(line), error: line => errors.push(line) }, setExitCode: n => { code = n; },
    });
    await program.parseAsync(['node', 'elanous', 'secret', 'browser-field', 'my-info:personal', ...flags]);
    if (flags.length === 1 && flags[0] === '--check') {
      expect(code).toBe(0);
      expect(lines).toEqual(['{"name":"my-info:personal","exists":true,"fields":{"contact.phone":true}}']);
    } else {
      expect(code).toBe(1);
      expect(errors).toEqual(['secret browser-field failed']);
      expect(lines).toEqual([]);
    }
    expect(touched).toBe(false);
    expect(JSON.stringify({ lines, errors })).not.toContain('synthetic-private');
  }
});

// VAULT-SIGNS-IN-THE-RIGHT-ACCOUNT — whose vault a saved sign-in goes to. Made-up members, a store in memory, an owner file of its own.
type Said = { code: number | undefined; out: string; writes: number; owner: unknown };
async function saveInto(ownerPath: string, who: { member?: string; orgs?: { orgId: string; slug: string; companyLogin: boolean }[]; companyKeys?: boolean; claim?: string; fails?: string }): Promise<Said> {
  let code: number | undefined, writes = 0, asked = '';
  const out: string[] = [];
  const program = new Command().exitOverride();
  registerSecretSiteCommand(program.command('secret'), {
    isStdoutTTY: () => false, initializeBackend: () => {}, ownerPath, companyKeys: () => who.companyKeys === true,
    readInput: async () => JSON.stringify({ username: 'alice', password: 'synthetic-pass', session: 'synthetic-session', ...(who.claim ? { claim: { kind: who.claim } } : {}) }),
    readAccount: async session => { asked = session ?? ''; if (who.fails) throw new Error(who.fails); return who.member ? { memberId: who.member, orgs: who.orgs ?? [] } : null; },
    getSecret: async () => undefined, listSecrets: async () => [],
    importSecrets: async () => { writes++; return { imported: true, conflicts: [], changedSinceConfirmation: false }; },
    output: { log: line => out.push(line), error: line => out.push(line) }, setExitCode: c => { code = c; },
  });
  await program.parseAsync(['node', 'elanous', 'secret', 'site', 'login.test', '--save-stdin']);
  expect(asked).toBe('synthetic-session');
  expect(out.join()).not.toContain('synthetic');
  return { code, out: out.join(), writes, owner: readVaultOwner(ownerPath) };
}

test('a sign-in is saved only into the vault of the member who is signed in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'whose-vault-'));
  const file = (name: string) => join(dir, name, 'vault-owner.json');
  const acme = [{ orgId: 'org-1', slug: 'acme', companyLogin: true }];
  const refused = (code: string, owner: unknown) => ({ code: 1, out: `secret site failed ${code}`, writes: 0, owner });
  const mine = { version: 1, kind: 'personal', memberId: 'member-a' } as const;
  try {
    // No owner yet: nothing is written until the person says whose vault it is, and the answer is kept only with the save.
    expect(await saveInto(file('new'), { member: 'member-a' })).toEqual(refused('BACKUP_OWNER_UNKNOWN', null));
    expect(await saveInto(file('new'), { member: 'member-a', claim: 'company' })).toEqual(refused('BACKUP_COMPANY_ACCOUNT_REQUIRED', null));
    expect(await saveInto(file('new'), { member: 'member-a', claim: 'personal' })).toEqual({ code: 0, out: '{"saved":true}', writes: 1, owner: mine });
    // From then on it is member-a's: another member, nobody, or an account that cannot be asked writes nothing.
    expect((await saveInto(file('new'), { member: 'member-a' })).writes).toBe(1);
    expect(await saveInto(file('new'), { member: 'member-b' })).toEqual(refused('BACKUP_OWNER_MISMATCH', mine));
    expect(await saveInto(file('new'), { member: 'member-b', claim: 'personal' })).toEqual(refused('BACKUP_OWNER_MISMATCH', mine));
    expect(await saveInto(file('new'), {})).toEqual(refused('BACKUP_SESSION_MISSING', mine));
    expect(await saveInto(file('new'), { fails: 'BACKUP_OFFLINE' })).toEqual(refused('BACKUP_OFFLINE', mine));
    expect(await saveInto(file('new'), { fails: 'BACKUP_ACCOUNT_UNKNOWN:401:signed-out' })).toEqual(refused('BACKUP_SESSION_EXPIRED', mine));
    // Company keys: only the company's own sign-in, never «personal», and never nobody.
    expect(await saveInto(file('hq'), { member: 'member-a', companyKeys: true })).toEqual(refused('BACKUP_COMPANY_ACCOUNT_REQUIRED', null));
    expect(await saveInto(file('hq'), { member: 'member-a', companyKeys: true, claim: 'personal' })).toEqual(refused('BACKUP_COMPANY_VAULT', null));
    expect(await saveInto(file('hq'), { companyKeys: true })).toEqual(refused('BACKUP_SESSION_MISSING', null));
    expect((await saveInto(file('hq'), { member: 'member-c', orgs: acme, companyKeys: true })).owner).toEqual({ version: 1, kind: 'company', memberId: 'member-c', orgId: 'org-1' });
    // Nobody signed in, no owner, no company keys: it stays on this computer as before, and no owner is made up.
    expect(await saveInto(file('alone'), {})).toEqual({ code: 0, out: '{"saved":true}', writes: 1, owner: null });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
