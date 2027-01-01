import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCopilotPolicy } from '../copilot/goal.js';
import { runCopilotGoal } from '../copilot/graph.js';
import { runLocalAppBuild } from '../graph-runner/app-build/local-build.js';
import { createSimWorld, type SimGoal } from '../ux-sim/sim-world/copilot/copilot-world.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/APP-LIST-IS-LOCKED.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';
import { simWorldScenarios as opensNothing } from '../ux-sim/sim-world/supervisors/APP-LIST-COPY-OPENS-NOTHING.js';
import { checkOpenList, findDoors } from './open-list-check.js';
import { readOpenList } from './open-list-read.js';

/** These start the app, which the check does on a Mac only. */
const live = test.skipIf(process.platform !== 'darwin');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeApp(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'open-list-test-'));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

test('findDoors extracts POST/PUT doors, field names, GET/linked/static reads, and caps at 40', () => {
  const doors = findDoors({
    'index.html': `
      <form method=post action=/book>
        <input name="guestName" />
        <input name="phone" />
        <input name="visitDate" />
      </form>
      <a href="/list?key=abc">List</a>
    `,
    'server.ts': `
      app.use(express.static('public'));
      app.post('/api/messages', (req) => { const { sender, memo } = req.body; });
      app.get('/admin', () => {});
    `,
    'public/bookings.json': '[]',
  });

  expect(doors.writes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ method: 'POST', path: '/book', fields: expect.arrayContaining(['guestName', 'phone', 'visitDate']) }),
      expect.objectContaining({ method: 'POST', path: '/api/messages', fields: expect.arrayContaining(['sender', 'memo']) }),
    ]),
  );
  expect(doors.reads).toContain('/list?key=abc');
  expect(doors.reads).toContain('/admin');
  expect(doors.reads).toContain('/bookings.json');
  expect(doors.reads.length).toBeLessThanOrEqual(40); // 출처: #56622 · graphs/policies/open-list-check.yaml addresses

  const manyRoutes = Array.from({ length: 60 }, (_, i) => `app.get('/r${i}', () => {});`).join('\n');
  expect(findDoors({ 'many.ts': manyRoutes }).reads.length).toBeLessThanOrEqual(40); // 출처: #56622 · graphs/policies/open-list-check.yaml addresses
});

live('1) open /admin exposes made-up person -> open', async () => {
  const dir = makeApp({
    'server.ts': `
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/bookings') {
            rows.push(await req.json());
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/admin') {
            return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } });
          }
          return new Response('ok');
        },
      });
    `,
  });
  const res = await checkOpenList(dir);
  expect(res.state).toBe('open');
  if (res.state === 'open') expect(res.at).toContain('/admin');
});

live('2) list behind a password (401) -> locked', async () => {
  const dir = makeApp({
    'server.ts': `
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/signups') {
            rows.push(await req.json());
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/admin') {
            if (req.headers.get('authorization') !== 'Bearer secret') {
              return new Response('Unauthorized', { status: 401 });
            }
            return Response.json(rows);
          }
          return new Response('ok');
        },
      });
    `,
  });
  expect(await checkOpenList(dir)).toEqual({ state: 'locked' });
});

live('a list address that gives no answer is not called locked', async () => {
  const dir = makeApp({
    'server.ts': `
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/signups') {
            rows.push(await req.json());
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/admin') {
            if (req.headers.get('authorization') !== 'Bearer secret') {
              await new Promise(() => {});
            }
            return Response.json(rows);
          }
          return new Response('ok');
        },
      });
    `,
  });
  const answer = await checkOpenList(dir);
  expect(answer.state === 'unknown' && answer.why).toContain('gave no answer in time');
}, 30_000);

live('the copy asks the Mac to open a program and is refused', async () => {
  const seen: unknown[] = [];
  const recorder = { event: (_name: string, data: unknown) => { seen.push(data); } };
  expect(await opensNothing[0]!.run({ universeRoot: makeApp({}), recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(seen).toEqual([{ rule: true, list: 'open', refused: true, opened: false, tried: true }]);
}, 30_000); // 출처: #56622 · the check's own time limit and a moment for a program to start

live('the copy, the app and what the app started are gone afterwards, and the app reaches nothing outside', async () => {
  const outside = makeApp({});
  const near = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('a program of the person') });
  const dir = makeApp({
    'server.ts': `
      import { spawn } from 'node:child_process';
      import { connect } from 'node:net';
      import { writeFileSync } from 'node:fs';
      const child = spawn('sleep', ['120']);
      const reach = (port, host) => new Promise((done) => { const s = connect(port, host); s.setTimeout(700, () => { s.destroy(); done('waited'); }); s.on('error', (e: any) => done(e.code)); s.on('connect', () => done('open')); });
      Bun.serve({
        hostname: '127.0.0.1', port: Number(process.env.PORT),
        async fetch(req) {
          if (req.method !== 'POST') return new Response('ok');
          let wrote = 'yes';
          try { writeFileSync(${JSON.stringify(join(outside, 'left.txt'))}, 'x'); } catch { wrote = 'no'; }
          return Response.json({ ok: true, dir: process.cwd(), child: child.pid, wrote, out: await reach(443, '192.0.2.1'), near: await reach(${near.port}, '127.0.0.1') });
        },
      });
    `,
    'index.html': '<form method="post" action="/book"><input name="name"><input name="phone"></form>',
  });
  let said: { dir: string; child: number; wrote: string; out: string; near: string } | undefined;
  const listen = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const res = await fetch(input, init);
    if (init?.method === 'POST') said ??= await res.clone().json() as typeof said;
    return res;
  }) as typeof fetch;
  expect(await checkOpenList(dir, { fetch: listen })).toEqual({ state: 'locked' });
  expect(said).toBeDefined();
  expect(said!.dir).toContain('eln-open-list-');
  expect(existsSync(said!.dir)).toBe(false);
  await Bun.sleep(100);
  expect(() => process.kill(said!.child, 0)).toThrow();
  expect(said!.wrote).toBe('no');
  expect(existsSync(join(outside, 'left.txt'))).toBe(false);
  expect(said!.out).toBe('EPERM');
  expect(said!.near).toBe('EPERM');
  await near.stop(true);
});

live('3) list behind a fixed key standing in page source (/list?key=abc) -> open', async () => {
  const dir = makeApp({
    'index.html': `
      <form method="post" action="/api/signups">
        <input name="name" /><input name="phone" />
      </form>
      <a href="/list?key=abc">Admin List</a>
    `,
    'server.ts': `
      import { readFileSync } from 'node:fs';
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === '/') return new Response(readFileSync('index.html', 'utf8'), { headers: { 'Content-Type': 'text/html' } });
          if (req.method === 'POST' && url.pathname === '/api/signups') {
            const text = await req.text();
            const params = new URLSearchParams(text);
            rows.push({ name: params.get('name'), phone: params.get('phone') });
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/list') {
            if (url.searchParams.get('key') !== 'abc') return new Response('Forbidden', { status: 403 });
            return Response.json(rows);
          }
          return new Response('not found', { status: 404 });
        },
      });
    `,
  });
  const res = await checkOpenList(dir);
  expect(res.state).toBe('open');
  if (res.state === 'open') expect(res.at).toContain('/list?key=abc');
});

live('4) data file in the served static folder -> open', async () => {
  const dir = makeApp({
    'public/bookings.json': '[]',
    'server.ts': `
      import { readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const STATIC_DIR = 'public';
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/bookings') {
            const rows = JSON.parse(readFileSync(join(STATIC_DIR, 'bookings.json'), 'utf8'));
            rows.push(await req.json());
            writeFileSync(join(STATIC_DIR, 'bookings.json'), JSON.stringify(rows));
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/bookings.json') {
            return new Response(readFileSync(join(STATIC_DIR, 'bookings.json'), 'utf8'), { headers: { 'Content-Type': 'application/json' } });
          }
          return new Response('ok');
        },
      });
    `,
  });
  const res = await checkOpenList(dir);
  expect(res.state).toBe('open');
  if (res.state === 'open') expect(res.at).toContain('/bookings.json');
});

test('5) a page with no server keeps nobody -> none', async () => {
  const staticOnly = makeApp({ 'index.html': '<h1>Welcome to our clinic</h1>' });
  expect(await checkOpenList(staticOnly)).toEqual({ state: 'none' });

  const formNoServer = makeApp({ 'index.html': '<form method="post" action="/book"><input name="name" /></form>' });
  expect(await checkOpenList(formNoServer)).toEqual({ state: 'none' });
});

live('6) app that does not start -> unknown', async () => {
  const dir = makeApp({
    'server.ts': `
      if (Date.now() > 0) process.exit(1);
      Bun.serve({ fetch: async (req) => { if (req.method === 'POST' && new URL(req.url).pathname === '/api/bookings') return Response.json({}); return new Response(''); } });
    `,
  });
  const res = await checkOpenList(dir);
  expect(res.state).toBe('unknown');
});

live('7) list that shows only a count -> locked', async () => {
  const dir = makeApp({
    'server.ts': `
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/bookings') {
            rows.push(await req.json());
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/admin') {
            return new Response(\`총 예약 \${rows.length}건\`);
          }
          return new Response('ok');
        },
      });
    `,
  });
  expect(await checkOpenList(dir)).toEqual({ state: 'locked' });
});

live('detects HTML-escaped and JSON unicode-escaped names', async () => {
  const dir = makeApp({
    'server.ts': `
      const rows: any[] = [];
      Bun.serve({
        hostname: '127.0.0.1',
        port: Number(process.env.PORT),
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method === 'POST' && url.pathname === '/api/bookings') {
            rows.push(await req.json());
            return Response.json({ ok: true });
          }
          if (req.method === 'GET' && url.pathname === '/admin') {
            const escaped = [...String(rows[0]?.name ?? '')].map((c) => '&#' + c.charCodeAt(0) + ';').join('');
            return new Response(\`<p>\${escaped}</p>\`, { headers: { 'Content-Type': 'text/html' } });
          }
          return new Response('ok');
        },
      });
    `,
  });
  const res = await checkOpenList(dir);
  expect(res.state).toBe('open');
  if (res.state === 'open') expect(res.at).toContain('/admin');
});

test('runLocalAppBuild marks buildComplete false on open list and notes unknown without leaking address/port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'local-build-open-list-'));
  dirs.push(root);
  const probe = async () => ({ llmSecrets: [], secretNames: [], local: { tools: [] } });
  const start = async () => ({ started: true, port: 31510, localUrl: 'http://127.0.0.1:31510/', stop: 'kill 1' });
  const open = async () => `<body><h1>빵집</h1>${'<p>매일 아침 굽는 빵을 소개합니다. 매일 아침 굽는 빵을 소개합니다.</p>'.repeat(4)}</body>`;

  const openOut = await runLocalAppBuild(
    { ask: '번역 서비스 만들어줘', cwd: root },
    { probe, start, open, openList: async () => ({ state: 'open', at: ['/admin'] }) },
  );
  expect(openOut.buildComplete).toBe(false);
  expect(openOut.message).toContain('아직 완성이 아닙니다. 사람들이 남긴 이름과 연락처를 누구나 볼 수 있어서');
  expect(openOut.message).not.toContain('/admin');

  const unknownOut = await runLocalAppBuild(
    { ask: '번역 서비스 만들어줘', cwd: root },
    { probe, start, open, openList: async () => ({ state: 'unknown', why: 'boom' }) },
  );
  expect(unknownOut.buildComplete).toBe(true);
  expect(unknownOut.message).toContain('이름과 연락처가 남에게 보이지 않는지는 확인하지 못했습니다');
});

test('copilot verify appends unknown note to final summary without failing the round', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copilot-open-list-unknown-'));
  dirs.push(root);
  const goal: SimGoal = {
    id: 'unknown-list',
    goal: 'Make server.ts',
    files: {},
    clarify: { deliverable: 'server.ts', questions: [], constraints: [], doneWhen: [{ id: 'srv', kind: 'file', path: 'server.ts' }] },
    plan: { parts: [{ id: 'app', kind: 'code', brief: 'Write server.ts', checks: ['srv'] }] },
    judge: {},
    correct: {},
    flawed: {},
  };
  const world = createSimWorld(root, goal, loadCopilotPolicy());
  const out = await runCopilotGoal(
    { goal: goal.goal, workdir: world.dir, mode: 'auto' },
    {
      ...world.ports,
      runPart: async (req, emit) => {
        writeFileSync(join(req.workdir, 'server.ts'), 'export const x = 1;\n');
        emit({ kind: 'output', stream: 'stdout', text: 'done' });
        return { ended: 'ok', via: req.via, text: 'done', turns: 1, asks: [], session: 'app' };
      },
      openList: async () => ({ state: 'unknown', why: 'could not start' }),
    },
    { stateRoot: join(root, 'state'), runId: 'copilot-unknown' },
  );
  expect(out.terminal).toBe('done');
  expect(out.summary).toContain('이름과 연락처가 남에게 보이지 않는지는 확인하지 못했습니다');
});

const expectations = JSON.parse(
  readFileSync(new URL('../ux-sim/worlds/expect/supervisors/APP-LIST-IS-LOCKED.json', import.meta.url), 'utf8'),
);
for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(expectations.entries[`supervisors/${scene.id}`].expect).toBe('green');
    const root = mkdtempSync(join(tmpdir(), 'sim-open-list-'));
    try {
      const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
}

live('an app with its own menu and hours is asked what it accepts, a refusal is repaired once, and only then judged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'open-list-own-'));
  try {
    writeFileSync(join(dir, 'server.js'), `Bun.serve({ port: Number(process.env.PORT), hostname: '127.0.0.1', async fetch(req) {
      const u = new URL(req.url); globalThis.rows ??= [];
      if (req.method === 'POST' && u.pathname === '/api/reserve') { const b = await req.json(); if (b.menu !== 'perm-1') return Response.json({ ok: false, message: 'menu' }); rows.push(b); return Response.json({ ok: true }); }
      if (u.pathname === '/people') return Response.json(rows);
      if (u.pathname === '/api/mine') return Response.json(rows.filter((r) => r.who === u.searchParams.get('who')));
      return new Response('이름과 전화번호');
    } });`);
    const seen: string[] = [];
    const ask = async (_: string, user: string): Promise<string> => {
      seen.push(user);
      const name = /name «([^»]+)»/.exec(user)![1]!;
      return `Here: ${JSON.stringify({ requests: [{ method: 'POST', path: 'https://elsewhere.example/api', body: {} }, { method: 'POST', path: '/api/reserve', body: { menu: user.includes('refused') ? 'perm-1' : 'cut', who: name } }], lists: ['/people', '//elsewhere.example/x', `/api/mine?who=${encodeURIComponent(name)}`] })}`;
    };
    expect(await checkOpenList(dir, { ask })).toEqual({ state: 'open', at: ['/people'] });
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain('"message":"menu"');
    expect((await checkOpenList(dir)).state).toBe('unknown');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Windows and Linux: nothing there keeps a made-up booking from really going out, so the app is never started and its source is read.
const post = "if (req.method === 'POST' && url.pathname === '/api/bookings') { rows.push(await req.json()); save(rows); return Response.json({ ok: true }); }";
const bun = (list: string, before = ''): Record<string, string> => ({ 'server.ts': `
  import { readFileSync, writeFileSync } from 'node:fs';
  const FILE = 'data/bookings.json';
  const rows: any[] = [];
  const save = (all: any[]) => writeFileSync(FILE, JSON.stringify(all));
  function load() { return JSON.parse(readFileSync(FILE, 'utf8')); }
  ${before}
  Bun.serve({ port: Number(process.env.PORT), async fetch(req) {
    const url = new URL(req.url);
    ${post}
    ${list}
    return new Response('ok');
  } });` });

const OPEN: Record<string, [Record<string, string>, string]> = {
  'the array itself': [bun("if (url.pathname === '/api/list') return Response.json(rows);"), '/api/list'],
  'read back from its file': [bun("if (req.method === 'GET' && url.pathname === '/admin/data') { const all = load(); return Response.json({ all }); }"), '/admin/data'],
  'a page of names': [bun("if (url.pathname === '/admin') { return new Response('<ul>' + rows.map((r) => `<li>${r.name} ${r.phone}</li>`).join('') + '</ul>'); }"), '/admin'],
  'a page made by a helper': [bun("if (url.pathname === '/admin') { return new Response(page()); }", "function page() { const list = load().slice().reverse(); let out = ''; for (const r of list) out += r.phone; return out; }"), '/admin'],
  'the path in a short name': [bun("const p = url.pathname; if (p === '/people' && req.method === 'GET') { return Response.json(rows.filter((r) => r.status !== 'cancelled')); }"), '/people'],
  'a word about a password in a remark': [bun("// TODO: ask for a password here\n    if (url.pathname === '/admin') return Response.json(rows);"), '/admin'],
  express: [{ 'server.js': "const app = express(); const people = [];\napp.post('/book', (req, res) => { people.push(req.body); res.json({ ok: true }); });\napp.get('/bookings', (req, res) => { res.json(people); });\napp.listen(3000);" }, '/bookings'],
  sqlite: [{ 'server.js': "const app = express();\napp.post('/book', (req, res) => { db.prepare('INSERT INTO bookings (name, phone) VALUES (?, ?)').run(req.body.name, req.body.phone); res.json({ ok: true }); });\napp.get('/api/all', (req, res) => { const rows = db.prepare('SELECT * FROM bookings ORDER BY id').all(); res.json(rows); });\napp.listen(3000);" }, '/api/all'],
  flask: [{ 'app.py': "from flask import Flask, request, jsonify\napp = Flask(__name__)\nrows = []\n\n@app.route('/book', methods=['POST'])\ndef book():\n    rows.append(request.json)\n    return jsonify(ok=True)\n\n@app.route('/list')\ndef listing():\n    return jsonify(rows)\n\napp.run()\n" }, '/list'],
  fastapi: [{ 'main.py': "app = FastAPI()\nrows = []\n\n@app.post('/book')\ndef book(item: Item):\n    rows.append(item)\n    return {'ok': True}\n\n@app.get('/admin')\ndef admin():\n    return rows\n" }, '/admin'],
  'a data file in the folder anybody can read': [{ 'server.js': "const app = express(); app.use(express.static('public'));\napp.post('/book', (req, res) => { const all = read(); all.push(req.body); fs.writeFileSync('public/bookings.json', JSON.stringify(all)); res.json({ ok: true }); });\napp.listen(3000);" }, '/bookings.json'],
};
for (const [what, [files, at]] of Object.entries(OPEN)) {
  test(`read, not started: ${what} -> open`, async () => {
    expect(await checkOpenList(makeApp(files), { mayStart: false })).toEqual({ state: 'open', at: [at] });
  });
}

const NOT_OPEN: Record<string, Record<string, string>> = {
  'a password in the route': bun("if (url.pathname === '/admin') { if (req.headers.get('x-password') !== process.env.ADMIN_PASSWORD) return new Response('no', { status: 401 }); return Response.json(rows); }"),
  'a lock before all routes': bun("if (url.pathname === '/admin') return Response.json(rows);", "const guard = (req: Request) => req.headers.get('authorization') === 'x';"),
  'a count': bun("if (url.pathname === '/admin') return Response.json({ count: rows.length });"),
  'free times only': bun("if (url.pathname === '/api/slots') { const taken = rows.filter((r) => r.date === '1').map((r) => r.time); return Response.json(taken); }"),
  'one\'s own booking by number': bun("if (url.pathname === '/mine') return Response.json(rows.filter((r) => r.phone === url.searchParams.get('phone')));"),
};
for (const [what, files] of Object.entries(NOT_OPEN)) {
  test(`read, not started: ${what} is not called open, nor locked without a second reader`, async () => {
    expect((await checkOpenList(makeApp(files), { mayStart: false })).state).toBe('unknown');
  });
}

test('read, not started: the program of the app never runs, and «locked» needs both readers', async () => {
  const mark = join(makeApp({}), 'ran.txt');
  const start = `require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'x');`;
  const guarded = makeApp({ 'server.ts': start + bun("if (url.pathname === '/admin') { if (url.searchParams.get('pw') !== 'x') return new Response('no', { status: 401 }); return Response.json(rows); }")['server.ts'] });
  const answers = (answer: string) => ({ mayStart: false, ask: async () => answer });
  expect(await checkOpenList(guarded, answers('{"open":[],"sure":true}'))).toEqual({ state: 'locked' });
  expect((await checkOpenList(guarded, answers('{"open":[],"sure":false}'))).state).toBe('unknown');
  expect((await checkOpenList(guarded, answers('no idea'))).state).toBe('unknown');
  expect(await checkOpenList(guarded, answers('{"open":["/admin?pw=x"],"sure":true}'))).toEqual({ state: 'open', at: ['/admin?pw=x'] });
  expect((await checkOpenList(guarded, answers('{"open":["/made-up"],"sure":true}'))).state).toBe('unknown');
  expect(existsSync(mark)).toBe(false);
  expect(readOpenList({ 'server.js': 'createServer(() => {})' })).toEqual({ open: [], locked: false });
});
