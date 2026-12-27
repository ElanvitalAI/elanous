import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { digest8, normalizeValue, safeReason, parseSsotPolicy, registerSecretSsotCommands, ssotPolicyPath, type ShellTarget, type SsotPolicy } from './secret-ssot-cli.js';
import { loadHostTagSchema, tagError } from '../kit/resource-facts/host-tags.js';

// Fake values only — never a real key.
const POLICY: SsotPolicy = parseSsotPolicy(`version: 1
ssot: { backend: gcp, project: sim-project-1, labels: { owner: op } }
shell: { topic: shell-keys, cache_dir: .cache, keys: [ { name: FAKE_A_KEY, file: fake_a_key, aliases: ['cred:fake.api_key'] }, { name: FAKE_B_KEY, file: fake_b_key } ] }
vault: { keys: [ { name: FAKE_EVENT_KEY } ] }
`);

function world(opts: { ssot?: Record<string, string>; local?: Record<string, string>; down?: string[]; stdin?: string; mark?: () => void; ssotLabels?: Record<string, Record<string, string>> } = {}) {
  const ssot = new Map(Object.entries(opts.ssot ?? {}));
  const labels = new Map<string, Record<string, string>>(Object.entries(opts.ssotLabels ?? {}));
  const local = new Map(Object.entries(opts.local ?? {}));
  const files = new Map<string, string>();
  const logs: string[] = []; const errs: string[] = []; let code = -1;
  const targets: ShellTarget[] = [{ host: 'sim-hq', local: true }, { host: 'sim-host-a', local: false }, { host: 'sim-host-b', local: false }];
  const program = new Command().exitOverride();
  const secret = program.command('secret');
  registerSecretSsotCommands(secret, {
    policy: () => POLICY,
    ssot: () => ({ get: async (n) => ssot.get(n), labels: async (n) => (ssot.has(n) ? labels.get(n) ?? {} : undefined), set: async (n, v, l) => { ssot.set(n, v); labels.set(n, { ...l }); } }),
    getLocal: async (n) => local.get(n),
    setLocal: async (n, v) => { local.set(n, v); },
    initializeBackend: () => {},
    ...(opts.mark ? { markCompanyVault: opts.mark } : {}),
    targets: () => targets,
    writeHostFile: async (t, dir, f, v) => { if (opts.down?.includes(t.host)) throw new Error('down'); files.set(`${t.host}:${dir}/${f}`, v); },
    readHostDigests: async (t, _d, fs) => { if (opts.down?.includes(t.host)) throw new Error('down'); const o: Record<string, string> = {}; for (const f of fs) { const v = files.get(`${t.host}:.cache/${f}`); if (v) o[f] = digest8(v); } return o; },
    promptSecret: async () => 'prompted-fake-value',
    readStdin: async () => opts.stdin,
    now: () => new Date('2026-12-09T06:30:00Z'),
    output: { log: (l) => logs.push(l), error: (l) => errs.push(l) },
    setExitCode: (c) => { code = c; },
  });
  const run = async (...argv: string[]) => { await program.parseAsync(['secret', 'ssot', ...argv], { from: 'user' }); return { out: logs.at(-1) ?? '', err: errs.at(-1) ?? '', code }; };
  return { run, ssot, labels, local, files, logs, errs };
}

describe('secret ssot (SECRETS-SSOT-GCP)', () => {
  test('policy in the repo parses and its topic selector uses known tags', () => {
    const p = parseSsotPolicy(readFileSync(ssotPolicyPath(), 'utf8'));
    expect(p.shell.keys.find((k) => k.name === 'GEMINI_API_KEY')?.aliases).toEqual(['cred:gemini.api_key']);
    expect(p.shell.keys.length).toBeGreaterThan(10);
    const schema = loadHostTagSchema();
    const sel = schema.topics[p.shell.topic]?.select;
    expect(sel).toBeTruthy();
    expect(tagError('shell:keys', schema)).toBeNull();
  });

  test('policy refuses absolute cache dirs and duplicate names', () => {
    expect(() => parseSsotPolicy('version: 1\nssot: { backend: gcp, project: sim-project-1 }\nshell: { topic: t, cache_dir: /etc, keys: [ { name: A, file: a } ] }')).toThrow();
    expect(() => parseSsotPolicy('version: 1\nssot: { backend: gcp, project: sim-project-1 }\nshell: { topic: t, cache_dir: .cache, keys: [ { name: A, file: a }, { name: A, file: b } ] }')).toThrow();
  });

  test('only a key that is or becomes ours marks a company vault, and a refusal comes before the write', async () => {
    let marks = 0;
    const mark = () => { marks += 1; };
    await world({ mark }).run('pull', '--names', 'FAKE_B_KEY');
    await world({ mark, ssot: { FAKE_B_KEY: 'a' }, local: { FAKE_B_KEY: 'b' } }).run('pull', '--names', 'FAKE_B_KEY');
    await world({ mark, ssot: { FAKE_B_KEY: 'a' } }).run('pull', '--dry-run', '--names', 'FAKE_B_KEY');
    expect(marks).toBe(0);
    await world({ mark, ssot: { FAKE_B_KEY: 'a' }, local: { FAKE_B_KEY: 'a' } }).run('pull', '--names', 'FAKE_B_KEY');
    expect(marks).toBe(1);
    const refused = world({ mark: () => { throw new Error('BACKUP_COMPANY_VAULT'); }, ssot: { FAKE_B_KEY: 'a' } });
    expect((await refused.run('pull', '--names', 'FAKE_B_KEY')).code).not.toBe(0);
    expect(refused.local.size).toBe(0);
  });

  test('normalizeValue drops one trailing newline and refuses multi-line', () => {
    expect(normalizeValue('abc\n')).toBe('abc');
    expect(normalizeValue('abc\n\n')).toBe('abc');
    expect(normalizeValue('abc\r\n')).toBe('abc');
    expect(normalizeValue('a\nb')).toBeUndefined();
    expect(normalizeValue('  ')).toBeUndefined();
  });

  test('pull mirrors SSOT into the vault; dry-run writes nothing; output has no values', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-a-v1\n' }, local: {} });
    const dry = await w.run('pull', '--dry-run');
    expect(JSON.parse(dry.out)).toMatchObject({ wouldChange: ['FAKE_A_KEY'], absentInSsot: ['FAKE_B_KEY', 'FAKE_EVENT_KEY'] });
    expect(w.local.size).toBe(0);
    const r = await w.run('pull');
    expect(w.local.get('FAKE_A_KEY')).toBe('fake-a-v1');
    expect(w.local.get('cred:fake.api_key')).toBe('fake-a-v1');
    expect(r.out).not.toContain('fake-a-v1');
  });

  test('12-09 lesson: a mirror holding a different (newer) value is a conflict — pull never overwrites it without --prefer ssot', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-old-dead' }, local: { FAKE_A_KEY: 'fake-new-live' } });
    const r = await w.run('pull');
    expect(r.code).toBe(4);
    expect(JSON.parse(r.out).conflicts).toEqual(['FAKE_A_KEY']);
    expect(w.local.get('FAKE_A_KEY')).toBe('fake-new-live');
    expect(w.errs.join('\n')).not.toContain('fake-');
    await w.run('pull', '--prefer', 'ssot');
    expect(w.local.get('FAKE_A_KEY')).toBe('fake-old-dead');
  });

  test('an SSOT value labelled validity=invalid is never pulled, and push replaces it without --prefer', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-old-dead' }, local: { FAKE_A_KEY: 'fake-new-live' }, ssotLabels: { FAKE_A_KEY: { validity: 'invalid-20261209' } } });
    const pull = await w.run('pull', '--prefer', 'ssot');
    expect(JSON.parse(pull.out).invalidInSsot).toEqual(['FAKE_A_KEY']);
    expect(w.local.get('FAKE_A_KEY')).toBe('fake-new-live');
    const push = await w.run('push');
    expect(push.code).toBe(0);
    expect(w.ssot.get('FAKE_A_KEY')).toBe('fake-new-live');
    expect(w.labels.get('FAKE_A_KEY')?.validity).toBeUndefined();
  });

  test('push refuses to replace a live, different SSOT value unless --prefer mirror', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-ssot' }, local: { FAKE_A_KEY: 'fake-mirror' } });
    expect((await w.run('push')).code).toBe(4);
    expect(w.ssot.get('FAKE_A_KEY')).toBe('fake-ssot');
    await w.run('push', '--prefer', 'mirror');
    expect(w.ssot.get('FAKE_A_KEY')).toBe('fake-mirror');
  });

  test('rotate: SSOT first (labels stamped), then mirror, then every host; one unreachable host named, exit 3', async () => {
    const w = world({ stdin: 'fake-new-v2\n', down: ['sim-host-b'] });
    const r = await w.run('rotate', 'FAKE_A_KEY');
    expect(w.ssot.get('FAKE_A_KEY')).toBe('fake-new-v2');
    expect(w.labels.get('FAKE_A_KEY')).toMatchObject({ owner: 'op', rotated_at: '20261209' });
    expect(w.local.get('FAKE_A_KEY')).toBe('fake-new-v2');
    expect(w.local.get('cred:fake.api_key')).toBe('fake-new-v2');
    expect(w.files.get('sim-hq:.cache/fake_a_key')).toBe('fake-new-v2');
    expect(w.files.get('sim-host-a:.cache/fake_a_key')).toBe('fake-new-v2');
    const body = JSON.parse(r.out);
    expect(body.hosts.find((h: any) => h.host === 'sim-host-b')).toMatchObject({ unreachable: true, failed: ['FAKE_A_KEY'] });
    expect(r.code).toBe(3);
    expect(w.logs.join('\n')).not.toContain('fake-new-v2');
  });

  test('rotate falls back to the hidden prompt when stdin is empty; refuses unknown names', async () => {
    const w = world({ stdin: '' });
    await w.run('rotate', 'FAKE_B_KEY');
    expect(w.ssot.get('FAKE_B_KEY')).toBe('prompted-fake-value');
    const bad = await w.run('rotate', 'NOT_IN_POLICY');
    expect(bad.code).toBe(2);
  });

  test('shell-sync skips names missing in the mirror and status reports same/missing/unreachable', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-a' }, local: { FAKE_A_KEY: 'fake-a', 'cred:fake.api_key': 'fake-a' }, down: ['sim-host-b'] });
    const r = await w.run('shell-sync', '--host', 'sim-host-a');
    expect(JSON.parse(r.out)).toMatchObject({ missingInMirror: ['FAKE_B_KEY'], hosts: [{ host: 'sim-host-a', written: 1 }] });
    const s = await w.run('status', '--json');
    const rows = JSON.parse(s.out);
    expect(rows[0]).toMatchObject({ name: 'FAKE_A_KEY', mirror: 'same', hosts: { 'sim-host-a': 'same', 'sim-hq': 'missing', 'sim-host-b': 'unreachable' } });
    expect(rows[1].ssot).toBe('-');
  });
});

describe('failure lines (12-09 live: «pull failed» with no reason)', () => {
  test('pull names the id, the stage and a safe code — never a value', async () => {
    const w = world({ ssot: { FAKE_A_KEY: 'fake-secret-value' } });
    const program = new Command().exitOverride();
    const errs: string[] = [];
    registerSecretSsotCommands(program.command('secret'), {
      policy: () => POLICY,
      ssot: () => ({ get: async () => 'fake-secret-value', set: async () => {} }),
      getLocal: async () => undefined,
      setLocal: async (id) => { if (id.startsWith('cred:')) throw new Error('ELANOUS_CREDENTIAL_SLOT_UNSUPPORTED'); },
      initializeBackend: () => {}, promptSecret: async () => undefined,
      output: { log: () => {}, error: (l) => errs.push(l) }, setExitCode: () => {},
    });
    await program.parseAsync(['secret', 'ssot', 'pull', '--names', 'FAKE_A_KEY'], { from: 'user' });
    expect(errs.at(-1)).toContain('failed at cred:fake.api_key (mirror-write alias): ELANOUS_CREDENTIAL_SLOT_UNSUPPORTED');
    expect(errs.join('\n')).not.toContain('fake-secret-value');
    void w;
  });

  test('safeReason prints codes and own lines only; other messages collapse to the error class', () => {
    expect(safeReason(new Error('ELANOUS_X_Y'))).toBe('ELANOUS_X_Y');
    expect(safeReason(new Error('ssot read failed for FAKE_A_KEY'))).toBe('ssot read failed for FAKE_A_KEY');
    expect(safeReason(new TypeError('token sk-fake-123 rejected'))).toBe('TypeError');
  });

  test('rotate: a failure to list hosts is a warning after SSOT and mirror are written (exit 3, not a failed rotate)', async () => {
    const ssot = new Map<string, string>(); const local = new Map<string, string>(); const logs: string[] = []; let code = -1;
    const program = new Command().exitOverride();
    registerSecretSsotCommands(program.command('secret'), {
      policy: () => POLICY,
      ssot: () => ({ get: async (n) => ssot.get(n), set: async (n, v) => { ssot.set(n, v); } }),
      getLocal: async (n) => local.get(n), setLocal: async (n, v) => { local.set(n, v); },
      initializeBackend: () => {}, targets: () => { throw new Error('ELANOUS_REGISTRY_DOWN'); },
      promptSecret: async () => undefined, readStdin: async () => 'fake-v3',
      output: { log: (l) => logs.push(l), error: () => {} }, setExitCode: (c) => { code = c; },
    });
    await program.parseAsync(['secret', 'ssot', 'rotate', 'FAKE_B_KEY'], { from: 'user' });
    expect(ssot.get('FAKE_B_KEY')).toBe('fake-v3');
    expect(local.get('FAKE_B_KEY')).toBe('fake-v3');
    expect(JSON.parse(logs.at(-1)!)).toMatchObject({ rotated: 'FAKE_B_KEY', ssot: 'ok', mirror: 'ok', hostsError: 'ELANOUS_REGISTRY_DOWN' });
    expect(code).toBe(3);
  });

  test('SSOT-VAULT-KEYS: a vault-only key goes SSOT ⇄ mirror (push · pull · rotate · status) and is never written to a shell host', async () => {
    const w = world({ local: { FAKE_EVENT_KEY: 'fake-event-v1' } });
    const push = await w.run('push', '--names', 'FAKE_EVENT_KEY');
    expect(push.code).toBe(0);
    expect(w.ssot.get('FAKE_EVENT_KEY')).toBe('fake-event-v1');
    expect(push.out).not.toContain('fake-event-v1');
    const sync = await w.run('shell-sync', '--names', 'FAKE_EVENT_KEY');
    expect(sync.code).toBe(2);
    expect(sync.err).toContain('vault-only');
    await w.run('shell-sync'); // all shell keys: the vault key is not among them
    expect([...w.files.keys()].some((f) => f.includes('event'))).toBe(false);
    const w2 = world({ stdin: 'fake-event-v2\n' });
    const rot = await w2.run('rotate', 'FAKE_EVENT_KEY');
    expect(JSON.parse(rot.out)).toMatchObject({ rotated: 'FAKE_EVENT_KEY', hosts: [] });
    expect(w2.local.get('FAKE_EVENT_KEY')).toBe('fake-event-v2');
    expect(w2.files.size).toBe(0);
    const st = JSON.parse((await w2.run('status', '--json')).out) as Array<{ name: string; scope?: string; mirror: string; hosts: Record<string, string> }>;
    expect(st.find((r) => r.name === 'FAKE_EVENT_KEY')).toMatchObject({ scope: 'vault-only', mirror: 'same', hosts: {} });
    expect(() => parseSsotPolicy('version: 1\nssot: { backend: gcp, project: sim-project-1 }\nshell: { topic: t, cache_dir: .cache, keys: [ { name: A, file: a } ] }\nvault: { keys: [ { name: A } ] }')).toThrow(/duplicate/);
  });
});
