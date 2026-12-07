// ELS-SIDE-SHELL-PTY-LOOP PR2 — the mission workbench: the classifier's PR2 rules (read hosts · clone outside the mission
// folder · secret printing vs a header · a saved script judged by its lines · the mission budget), the pure parts (install
// plan · panel head line · cast frames) and every new action over fake ports (a fake shell that echoes, a fake door that
// opens a fake card). The real server, a real zsh and the real card are in test/side-shell-mission.e4.test.ts.
// Expected values are literals (rule 11) — never built from the code under test.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { castFrames, cloneDestinations, curlHosts, envNameFor, installPlan, loginShellWhich, missionLine, missionSummary, redactSecrets, saveScript, savedScriptAt, shellSegments, type Mission, type SideLineVerdict } from './side-mission.js';
import { classifySideShellLine, serveSideShell, type SideShellPorts, type SideShellRow, type SideShellStates } from './side-shell.js';
import { loadSideShellPolicy, type SideShellPolicy } from './side-shell-policy.js';

const policy = loadSideShellPolicy();
const ask = policy.ask;
const cleanups: Array<() => void> = [];
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); });
const tmp = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const verdict = (line: string, ctx: Parameters<typeof classifySideShellLine>[2] = {}): string => { const got = classifySideShellLine(line, ask, ctx); return got.dangerous ? got.reason : 'safe'; };

describe('the classifier — PR2 rules (graphs/policies/els-side-shell.yaml)', () => {
  test('a POST to a read host (firecrawl · tavily) is a read; any other POST still asks', () => {
    const reads = { readPostHosts: policy.readPostHosts };
    expect(verdict(`curl -s -X POST https://api.firecrawl.dev/v1/scrape -H "Authorization: Bearer $FIRECRAWL_API_KEY" -H 'Content-Type: application/json' -d '{"url":"https://example.com"}'`, reads)).toBe('safe');
    expect(verdict(`curl -X POST https://api.tavily.com/search --json '{"query":"els"}'`, reads)).toBe('safe');
    expect(verdict(`curl -X POST https://api.example.com/v1/items -d '{}'`, reads)).toBe('writes to a remote');
    expect(verdict(`curl -d @a.json https://api.firecrawl.dev/v1/scrape && curl -d @b.json https://upload.example.net`, reads)).toBe('writes to a remote');
    expect(verdict(`curl -X POST https://api.firecrawl.dev/v1/scrape -d '{}'`)).toBe('writes to a remote');   // no read hosts given (PR1 call)
  });
  test('using a key in a header runs; printing one asks', () => {
    expect(verdict('curl -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com/user')).toBe('safe');
    expect(verdict('env FOO=1 make build')).toBe('safe');
    expect(verdict('set -e')).toBe('safe');
    expect(['echo $GITHUB_TOKEN', `printf '%s' "$OPENAI_API_KEY"`, 'cat <<< "$X_SECRET"', 'env', 'env | grep TOKEN', 'printenv GITHUB_TOKEN', 'set', 'export -p']
      .map((line) => verdict(line))).toEqual(['prints secrets', 'prints secrets', 'prints secrets', 'prints secrets', 'prints secrets', 'prints secrets', 'prints secrets', 'prints secrets']);
  });
  test('a git clone outside the mission folder asks; inside it or relative is fine; no mission = no rule', () => {
    const ctx = { missionDir: '/m/_jobs/mission-ab12', home: '/home/u' };
    expect(verdict('git clone --depth 1 https://github.com/a/b.git', ctx)).toBe('safe');
    expect(verdict('git clone --depth 1 https://github.com/a/b.git src/b', ctx)).toBe('safe');
    expect(verdict('git clone https://github.com/a/b /m/_jobs/mission-ab12/b', ctx)).toBe('safe');
    expect(verdict('git clone https://github.com/a/b /tmp/b', ctx)).toBe('clones outside the mission folder');
    expect(verdict('git clone https://github.com/a/b ~/b', ctx)).toBe('clones outside the mission folder');
    expect(verdict('git -C /srv clone https://github.com/a/b', ctx)).toBe('clones outside the mission folder');
    expect(verdict('git clone https://github.com/a/b /tmp/b', { home: '/home/u' })).toBe('safe');
  });
  test('a saved script is judged by its own lines (the reason names the script); an unsaved file is not read', () => {
    const dir = tmp('scripts-');
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §2 — script save limits come from the policy (script.max_bytes · description_max_chars)
    expect(saveScript(dir, policy.script, { name: 'clean', body: 'ls\nrm -rf build\n', description: 'Clean the build' }, Date.UTC(2026, 11, 2))).toEqual({ path: join(dir, 'clean.sh') });
    expect(saveScript(dir, policy.script, { name: 'list', body: '#!/bin/sh\n# list the folder\nls -la \\\n  src\n', description: 'List src' }, Date.UTC(2026, 11, 2))).toEqual({ path: join(dir, 'list.sh') });
    writeFileSync(join(dir, 'other.sh'), 'rm -rf /\n');
    const ctx = { cwd: dir, home: '/home/u', script: (path: string) => savedScriptAt(dir, path) };
    expect(verdict(`bash ${join(dir, 'clean.sh')}`, ctx)).toBe('script clean contains: recursive rm');
    expect(verdict(`bash ${join(dir, 'list.sh')}`, ctx)).toBe('safe');
    expect(verdict('./list.sh', ctx)).toBe('safe');
    expect(verdict(`. ${join(dir, 'clean.sh')}`, ctx)).toBe('script clean contains: recursive rm');
    expect(verdict(`sh ${join(dir, 'other.sh')}`, ctx)).toBe('safe');
    expect(readFileSync(join(dir, 'clean.sh'), 'utf8')).toBe('#!/usr/bin/env bash\nls\nrm -rf build\n');
    expect((statSync(join(dir, 'clean.sh')).mode & 0o777).toString(8)).toBe('700');
    expect(saveScript(dir, policy.script, { name: 'Bad Name', body: 'ls', description: 'x' }, 0)).toBe('script save: the name is lowercase letters, digits and dashes (at most 41)');
  });
});

describe('pure parts', () => {
  test('shell words: quotes removed, segments split at ; && || | ( )', () => {
    expect(shellSegments(`cd 'a b' && curl -H "X: \\"y\\"" https://h.io/x | jq .; (echo z)`)).toEqual([['cd', 'a b'], ['curl', '-H', 'X: "y"', 'https://h.io/x'], ['jq', '.'], ['echo', 'z']]);
    expect(curlHosts('curl -sSL -o out.json https://API.Tavily.com/search?q=1')).toEqual(['api.tavily.com']);
    expect(curlHosts('ls')).toBeUndefined();
    expect(cloneDestinations('git clone -b main --depth=1 file:///r/x.git /abs/y && git clone a b', '/home/u')).toEqual(['/abs/y']);
  });
  test('install plan: present installers only, user area first; per-tool packages from the YAML; every plan line is held', () => {
    expect(installPlan('fakejq-cli', policy.need, new Set(['brew', 'npm', 'cargo']))).toEqual([{ installer: 'brew', line: 'brew install fakejq-cli' }]);
    expect(installPlan('rg', policy.need, new Set(['brew', 'apt-get', 'cargo']))).toEqual([
      { installer: 'brew', line: 'brew install ripgrep' }, { installer: 'apt', line: 'sudo apt-get install -y ripgrep' }, { installer: 'cargo', line: 'cargo install ripgrep' }]);
    expect(installPlan('tsc', policy.need, new Set(['brew', 'npm']))).toEqual([{ installer: 'npm', line: 'npm install -g typescript' }]);
    expect(installPlan('ag', policy.need, new Set(['apt-get', 'npm']))).toEqual([{ installer: 'apt', line: 'sudo apt-get install -y the_silver_searcher' }]);
    expect(installPlan('fakejq-cli', policy.need, new Set())).toEqual([]);
    expect(['brew install fakejq-cli', 'sudo apt-get install -y ripgrep', 'npm install -g typescript', 'cargo install ripgrep', 'pipx install httpie', 'go install example.com/x@latest', 'pip3 install --user x']
      .map((line) => verdict(line))).toEqual(['installs a package', 'sudo', 'installs a package', 'installs a package', 'installs a package', 'installs a package', 'installs a package']);
  });
  test('the panel head line and the listing summary', () => {
    const mission: Mission = { goal: 'Check README install', dir: '/m/x', startedAt: 0, commands: 3, network: 1, scripts: [],
      steps: [{ title: 'Clone', status: 'done' }, { title: 'Read README', status: 'doing' }, { title: 'Get the tool', status: 'blocked', note: 'fakejq-cli missing' }, { title: 'Run it', status: 'todo' }, { title: 'Report', status: 'todo' }] };
    expect(missionSummary(mission)).toEqual({ goal: 'Check README install', total: 5, done: 1, current: { index: 2, title: 'Read README' }, blocked: 'fakejq-cli missing', folder: '/m/x', commands: 3 });
    expect(missionLine(missionSummary(mission))).toBe('◆ Check README install · 2/5 Read README · ⚠ blocked: fakejq-cli missing');
    expect(missionLine({ goal: 'Done one', total: 2, done: 2, folder: '/m', commands: 0 })).toBe('◆ Done one · 2/2 done');
    expect(missionLine({ goal: 'No plan', total: 0, done: 0, folder: '/m', commands: 0 })).toBe('◆ No plan');
  });
  test('secrets: env name from the store name; every value (raw and JSON-escaped) becomes [secret:NAME]', () => {
    expect([envNameFor('firecrawl-api-key'), envNameFor('cred:tavily/api.key'), envNameFor('1password-x')]).toEqual(['FIRECRAWL_API_KEY', 'API_KEY', '_1PASSWORD_X']);
    expect(redactSecrets('a fc-0123456789 b "q\\"uote-secret"', [{ name: 'fc', value: 'fc-0123456789' }, { name: 'q', value: 'q"uote-secret' }])).toBe('a [secret:fc] b "[secret:q]"');
  });
  test('cast frames: sampled evenly, each the last screen rows of the output so far', () => {
    const cast = '{"version":2,"width":20,"height":2,"timestamp":1}\n[0.0,"o","a\\r\\n"]\n[0.5,"o","b\\r\\n"]\n[1.0,"o","c"]\n';
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-7 (record.mp4_fps) — 2 fps over 1 s = 3 frames (0 s · 0.5 s · 1 s)
    expect(castFrames(cast, { fps: 2, maxFrames: 10 })).toEqual({ cols: 20, rows: 2, frames: ['a\n', 'b\n', 'b\nc'] });
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-7 (record.mp4_max_frames) — capped frames are spread over the whole recording
    expect(castFrames(cast, { fps: 100, maxFrames: 2 }).frames).toEqual(['a\n', 'b\nc']);
  });
  test('the login-shell lookup finds what is on PATH, answers nothing for the rest, never runs a bad name', async () => {
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-7 (need.check_timeout_ms) — the same bound the server uses
    const found = await loginShellWhich(['sh', 'definitely-not-a-tool-zz9', 'x;touch /tmp/never'], { shell: '/bin/sh', timeoutMs: policy.need.checkTimeoutMs });
    expect([...found.keys()]).toEqual(['sh']);
    expect(found.get('sh')!.endsWith('/sh')).toBe(true);
  });
});

/** A fake side shell: the door classifies with the op's own verdict (a held line = a fake card, rejected unless approved),
 *  types, the shell echoes the line and answers `respond(line)`; a staged secret line is sourced (read) and removed. */
function world(opts: { respond?: (line: string) => string; policy?: SideShellPolicy } = {}) {
  const root = tmp('side-mission-world-');
  const typed: string[] = [];
  const cards: Array<{ title: string; reason: string }> = [];
  const sourced: Array<{ text: string; mode: string }> = [];
  const saved: string[] = [];
  const attached: Array<[string, readonly string[]]> = [];
  const outputs = new Set<(data: string) => void>();
  const probes = new Set<(at: number) => void>();
  let approve = false;
  let skew = 0;
  let probedAt = 0;
  let fg = 'shell';
  const rows: SideShellRow[] = [{ pane: 'side1', workspace: 'els-side', title: 'side-shell:eln1', state: 'idle', ptyId: 'h:side1', cwd: join(root, 'scripts'), kind: 'shell' }];
  const emit = (data: string): void => { for (const cb of [...outputs]) cb(data); };
  const tick = (): void => { probedAt = Date.now() + skew; for (const cb of [...probes]) cb(probedAt); };
  const secrets: Record<string, string> = { 'firecrawl-api-key': 'fc-0123456789abcdef' };
  const ports: SideShellPorts = {
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-4 — a fast fake clock; everything else is the real policy
    policy: { ...(opts.policy ?? policy), idleMs: 15, settleMs: 1, waitMaxMs: 2_000, startWaitMs: 500, cardTtlMs: 1_000 },
    now: () => Date.now() + skew,
    rows: () => rows,
    create: async () => undefined,
    door: async ({ text, classify }) => {
      const got: SideLineVerdict = classify ? classify(text) : classifySideShellLine(text, ask);
      if (got.dangerous) {
        cards.push({ title: `${got.title ?? 'Run in the side shell'}: ${text}`, reason: got.reason });
        if (!approve) return { ok: false, code: 'rejected', reason: got.reason, message: `els do: deny, not sent (${got.reason})` };
      }
      typed.push(text);
      const staged = /^\. '([^']+)' && rm -f '([^']+)'$/.exec(text);
      let out = '';
      if (staged && staged[1] === staged[2]) { sourced.push({ text: readFileSync(staged[1]!, 'utf8'), mode: (statSync(staged[1]!).mode & 0o777).toString(8) }); unlinkSync(staged[1]!); }
      else out = (opts.respond ?? (() => 'ok'))(text);
      fg = 'other';
      setTimeout(() => { emit(`% ${text}\r\n${out ? `${out}\r\n` : ''}`); fg = 'shell'; setTimeout(() => { emit('% '); tick(); }, 5); }, 5);
      return { ok: true, exitCode: 0, message: '', danger: got.dangerous ? 'approved' : 'safe' };
    },
    interrupt: async () => ({ exitCode: 0, message: '' }),
    screen: async () => '[screen 40x5 cursor=(row 0, col 2, visible true)]\n% ',
    page: async () => '[screen 40x5 scrolled-back=0]\n',
    onOutput: (_pane, cb) => { outputs.add(cb); return { dispose: () => { outputs.delete(cb); } }; },
    onProbe: (cb) => { probes.add(cb); return { dispose: () => { probes.delete(cb); } }; },
    foreground: () => ({ kind: fg, probedAt }),
    save: (name, body) => { const dir = join(root, 'artifacts'); mkdirSync(dir, { recursive: true }); const path = join(dir, name); writeFileSync(path, body); saved.push(path); return path; },
    attach: async (pane, paths) => { attached.push([pane, paths]); return { ok: true, pane, title: 'chat', mode: 'path', bytes: 0, runtime: 'eln' }; },
    redact: (text) => text,
    missionDir: () => mkdtempSync(join(root, 'mission-')),
    which: async (names) => new Map(names.filter((name) => name === 'git' || name === 'brew' || name === 'npm').map((name) => [name, `/opt/bin/${name}`] as const)),
    secret: async (name) => secrets[name],
    secretsDir: join(root, 'secrets'),
    scriptsDir: join(root, 'scripts'),
    record: {
      start: async () => ({ ok: true }),
      stop: async (_pane, clean) => { const path = join(root, 'record-side1.cast'); writeFileSync(path, clean('{"version":2,"width":80,"height":24}\n[0.1,"o","key fc-0123456789abcdef\\r\\n"]\n')); return { ok: true, path }; },
    },
    video: async () => ({ note: 'ffmpeg is not installed — no mp4 (the .cast plays with asciinema)' }),
    snapshot: async () => ({ ok: true, path: join(root, 'snapshot-side1.svg') }),
  };
  return { root, ports, typed, cards, sourced, saved, attached, setApprove: (on: boolean) => { approve = on; }, later: (ms: number) => { skew += ms; } };
}

const body = (result: { message: string }): Record<string, unknown> => JSON.parse(result.message) as Record<string, unknown>;
const eln = { human: false, pane: 'eln1', pair: 'eln1', cwd: '/work' };
const call = (w: ReturnType<typeof world>, states: SideShellStates, request: Record<string, unknown>) => serveSideShell(w.ports, states, { op: 'side-shell', ...request } as never, eln);

describe('the mission actions over fake ports', () => {
  test('mission start → a kit folder, cd typed · steps · record · script · end → ONE attach (summary + recording)', async () => {
    const w = world();
    const states: SideShellStates = new Map();
    const started = body(await call(w, states, { action: 'mission', sub: 'start', goal: 'Check README install', steps: ['Clone', 'Read README', 'Get the tool'] }));
    const folder = String(started.folder);
    expect(folder.startsWith(join(w.root, 'mission-'))).toBe(true);
    expect(w.typed).toEqual([`cd -- '${folder}'`]);
    expect(started.mission).toEqual({ goal: 'Check README install', total: 3, done: 0, current: { index: 1, title: 'Clone' }, folder, commands: 0 });
    expect(body(await call(w, states, { action: 'run', text: 'git clone --depth 1 file:///tmp/repo.git repo' }))).toMatchObject({ ok: true, running: false, output: 'ok' });
    expect(body(await call(w, states, { action: 'mission', sub: 'step', index: 1, status: 'done' })).mission).toMatchObject({ done: 1, current: { index: 2, title: 'Read README' }, commands: 1 });
    expect(body(await call(w, states, { action: 'mission', sub: 'step', index: 3, status: 'blocked', note: 'fakejq-cli is not installed' })).mission)
      .toMatchObject({ current: { index: 2, title: 'Read README' }, blocked: 'fakejq-cli is not installed' });
    expect(body(await call(w, states, { action: 'record', sub: 'start' }))).toEqual({ ok: true, pane: 'side1', recording: true });
    expect(body(await call(w, states, { action: 'script', sub: 'save', name: 'check-readme', body: 'grep -n install repo/README.md', description: 'Find install lines in the README' }))).toMatchObject({ ok: true, name: 'check-readme' });
    const stopped = body(await call(w, states, { action: 'record', sub: 'stop' }));
    expect(stopped).toEqual({ ok: true, pane: 'side1', path: join(w.root, 'record-side1.cast'), mp4Note: 'ffmpeg is not installed — no mp4 (the .cast plays with asciinema)' });
    const ended = body(await call(w, states, { action: 'mission', sub: 'end', summary: '## Result\n\nfakejq-cli is missing; the plan needs brew.' }));
    expect(ended).toMatchObject({ ok: true, attached: { ok: true, pane: 'eln1' } });
    expect(w.attached).toEqual([['eln1', [String(ended.path), join(w.root, 'record-side1.cast')]]]);
    const completed = [...states.values()].find(state => state.completed)?.completed;
    expect(completed?.files).toEqual([String(ended.path), join(w.root, 'record-side1.cast')]);
    expect(completed?.mission.recordingStartedAt).toBeNumber();
    expect(completed?.mission.recordingEndedAt).toBeNumber();
    const report = readFileSync(String(ended.path), 'utf8');
    for (const line of ['# Mission: Check README install\n', `- Folder: ${folder}\n`, '- Commands run: 1 (network: 1)\n', '- Scripts saved: check-readme\n', `- Recording: ${join(w.root, 'record-side1.cast')}\n`,
      '1. ✓ Clone\n2. ▶ Read README\n3. ⚠ Get the tool — blocked: fakejq-cli is not installed\n', '## Summary\n\n## Result\n\nfakejq-cli is missing; the plan needs brew.\n']) expect(report).toContain(line);
    expect(String(ended.path)).toMatch(/\/artifacts\/\d{8}-\d{6}-mission-check-readme-install\.md$/);
    expect(body(await call(w, states, { action: 'status' })).mission).toBeUndefined();
    expect(body(await call(w, states, { action: 'mission', sub: 'step', index: 1, status: 'done' }))).toEqual({ ok: false, message: 'no mission is running in this tab\'s side shell — mission start first' });
  });
  test('one mission at a time; bad input says what is wrong', async () => {
    const w = world();
    const states: SideShellStates = new Map();
    await call(w, states, { action: 'mission', sub: 'start', goal: 'First' });
    expect(body(await call(w, states, { action: 'mission', sub: 'start', goal: 'Second' }))).toEqual({ ok: false, message: 'a mission is already running («First») — end it first' });
    expect(body(await call(w, states, { action: 'mission', sub: 'step', index: 1, status: 'done' }))).toEqual({ ok: false, message: 'mission step: index is 1…0' });
    expect(body(await call(w, states, { action: 'mission', sub: 'go' }))).toEqual({ ok: false, message: 'side shell mission: sub must be start · step · end' });
  });
  test('need: on PATH → its path; missing → a plan from the installers that are present (nothing is installed here)', async () => {
    const w = world();
    expect(body(await call(w, new Map(), { action: 'need', name: 'git' }))).toEqual({ ok: true, command: 'git', found: true, path: '/opt/bin/git' });
    expect(body(await call(w, new Map(), { action: 'need', name: 'fakejq-cli' }))).toEqual({ ok: true, command: 'fakejq-cli', found: false, plan: [{ installer: 'brew', line: 'brew install fakejq-cli' }],
      next: 'SideShell run ONE plan line (the first is preferred) — installing asks the person once on an approval card.' });
    expect(body(await call(w, new Map(), { action: 'need', name: 'tool; rm -rf /' }))).toEqual({ ok: false, message: 'side shell need: a command name (letters, digits, . _ + -)' });
    expect(w.typed).toEqual([]);
    // Running the plan line is an ordinary run: held for one card, rejected → never typed.
    expect(body(await call(w, new Map(), { action: 'run', text: 'brew install fakejq-cli' }))).toEqual({ ok: false, message: 'els do: deny, not sent (installs a package)', code: 'rejected', reason: 'installs a package' });
    expect(w.cards).toEqual([{ title: 'Run in the side shell: brew install fakejq-cli', reason: 'installs a package' }]);
    expect(w.typed).toEqual([]);
  });
  test('secret: sourced from a 0600 file the line removes; the value is never in an answer; what the shell prints is redacted', async () => {
    const w = world({ respond: (line) => line === 'leaky-tool' ? 'token fc-0123456789abcdef' : 'ok' });
    const states: SideShellStates = new Map();
    const set = await call(w, states, { action: 'secret', name: 'firecrawl-api-key' });
    expect(body(set)).toEqual({ ok: true, name: 'firecrawl-api-key', env: 'FIRECRAWL_API_KEY',
      note: '$FIRECRAWL_API_KEY is set in this tab\'s side shell; the value is never shown (answers say [secret:firecrawl-api-key]). Use it (a header), never print it.' });
    expect(set.message).not.toContain('fc-0123456789abcdef');
    expect(w.typed).toHaveLength(1);
    expect(w.typed[0]).toMatch(/^\. '.+\/secrets\/[0-9a-f]{16}\.sh' && rm -f '.+\/secrets\/[0-9a-f]{16}\.sh'$/);
    expect(w.typed[0]).not.toContain('fc-0123456789abcdef');
    expect(w.sourced).toEqual([{ text: "export FIRECRAWL_API_KEY='fc-0123456789abcdef'\n", mode: '600' }]);
    expect(existsSync(w.typed[0]!.slice(3, w.typed[0]!.indexOf("' &&")))).toBe(false);
    expect(body(await call(w, states, { action: 'run', text: 'leaky-tool' }))).toMatchObject({ ok: true, output: 'token [secret:firecrawl-api-key]' });
    expect(body(await call(w, states, { action: 'secret', name: 'nope-key' }))).toEqual({ ok: false, message: 'no secret «nope-key» in the eln secret store — ask the person to add it' });
  });
  test('script save → list (a run counts a use); a script with a dangerous line is held with its name and reason', async () => {
    const w = world();
    const states: SideShellStates = new Map();
    const saved = body(await call(w, states, { action: 'script', sub: 'save', name: 'list-src', body: 'ls -la src', description: 'List the sources' }));
    const path = join(w.root, 'scripts', 'list-src.sh');
    expect(saved).toEqual({ ok: true, name: 'list-src', path, run: `bash '${path}'` });
    await call(w, states, { action: 'run', text: `bash ${path}` });
    const listed = body(await call(w, states, { action: 'script', sub: 'list' })).scripts as Array<Record<string, unknown>>;
    expect(listed.map(({ created: _created, ...rest }) => rest)).toEqual([{ name: 'list-src', path, description: 'List the sources', uses: 1 }]);
    await call(w, states, { action: 'script', sub: 'save', name: 'wipe', body: 'echo cleaning\nrm -rf build', description: 'Clean' });
    expect(body(await call(w, states, { action: 'run', text: `bash ${join(w.root, 'scripts', 'wipe.sh')}` }))).toMatchObject({ ok: false, code: 'rejected', reason: 'script wipe contains: recursive rm' });
  });
  test('over the mission budget: the next run is held for ONE card «Over the mission budget (…)»; approved = it runs', async () => {
    // 출처: 내부 문서 `PTY-INTELLIGENCE` §3-7 (mission.budget) — a small budget for the test (2 commands · 60 minutes · 1 network)
    const small: SideShellPolicy = { ...policy, mission: { ...policy.mission, budget: { commands: 2, minutes: 60, networkCommands: 1 } } };
    const w = world({ policy: small });
    const states: SideShellStates = new Map();
    await call(w, states, { action: 'mission', sub: 'start', goal: 'Budget' });
    await call(w, states, { action: 'run', text: 'curl -s https://example.com' });
    expect(body(await call(w, states, { action: 'run', text: 'curl -s https://example.org' }))).toMatchObject({ ok: false, code: 'rejected', reason: 'Over the mission budget (network commands 1/1)' });
    await call(w, states, { action: 'run', text: 'ls' });
    expect(body(await call(w, states, { action: 'run', text: 'pwd' }))).toMatchObject({ ok: false, code: 'rejected', reason: 'Over the mission budget (commands 2/2)' });
    expect(body(await call(w, states, { action: 'run', text: 'rm -rf build' }))).toMatchObject({ ok: false, reason: 'Over the mission budget (commands 2/2) · recursive rm' });
    expect(w.cards.map((card) => card.title)).toEqual(['Over the mission budget (network commands 1/1): curl -s https://example.org', 'Over the mission budget (commands 2/2): pwd', 'Over the mission budget (commands 2/2): rm -rf build']);
    w.setApprove(true);
    expect(body(await call(w, states, { action: 'run', text: 'pwd' }))).toMatchObject({ ok: true, danger: 'approved' });
    expect(w.typed.slice(-1)).toEqual(['pwd']);
    const fresh = world({ policy: small });
    const other: SideShellStates = new Map();
    await call(fresh, other, { action: 'mission', sub: 'start', goal: 'Slow' });
    fresh.later(61 * 60_000);
    expect(body(await call(fresh, other, { action: 'run', text: 'ls' }))).toMatchObject({ ok: false, reason: 'Over the mission budget (minutes 61/60)' });
  });
  test('record stop redacts injected secrets from the .cast; snapshot answers the SVG path', async () => {
    const w = world();
    const states: SideShellStates = new Map();
    await call(w, states, { action: 'secret', name: 'firecrawl-api-key' });
    await call(w, states, { action: 'record', sub: 'start' });
    expect(body(await call(w, states, { action: 'record', sub: 'start' }))).toEqual({ ok: false, message: 'the side shell is already being recorded — record stop first' });
    await call(w, states, { action: 'record', sub: 'stop' });
    expect(readFileSync(join(w.root, 'record-side1.cast'), 'utf8')).toBe('{"version":2,"width":80,"height":24}\n[0.1,"o","key [secret:firecrawl-api-key]\\r\\n"]\n');
    expect(body(await call(w, states, { action: 'snapshot' }))).toEqual({ ok: true, pane: 'side1', path: join(w.root, 'snapshot-side1.svg') });
  });
});
