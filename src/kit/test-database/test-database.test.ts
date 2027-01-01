import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { liveTestDatabaseDeps, loadTestDatabasePolicy, testDatabaseImage, removeLeftTestDatabases, throwAwayPostgres, type TestDatabaseDeps } from './index.js';

const policy = loadTestDatabasePolicy();
function fake(over: Partial<TestDatabaseDeps> & { rows?: string; fails?: string; ends?: number } = {}) {
  const asked: { args: string[]; env?: Readonly<Record<string, string>> }[] = [];
  const deps: TestDatabaseDeps = {
    start: (args, env) => { asked.push({ args: [...args], env }); return { ended: () => over.ends ?? null }; },
    docker: args => {
      asked.push({ args: [...args] });
      return { status: args[0] === over.fails ? 1 : 0, stdout: args[0] === 'ps' ? over.rows ?? '' : '' };
    },
    started: pid => pid === process.pid ? '777' : null, refuses: () => null, port: async () => 41234, answers: async () => null, now: () => 0, ...over,
  };
  return { asked, deps };
}

test('the database listens on this machine only, has its limit, and its password is in no command line', async () => {
  const { asked, deps } = fake();
  const made = await throwAwayPostgres(deps, policy);
  if (!('url' in made)) throw new Error(made.notMeasured);
  const run = asked.find(x => x.args[0] === 'run')!, password = new URL(made.url).password;
  expect(password).toMatch(/^[0-9a-f]{48}$/);
  expect(run.env).toEqual({ POSTGRES_PASSWORD: password });
  expect(JSON.stringify(asked.map(x => x.args))).not.toContain(password);
  expect(run.args.join(' ')).toContain('-e POSTGRES_PASSWORD -e POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 ');
  expect(run.args.join(' ')).toContain('-c listen_addresses=127.0.0.1 -c port=41234 ');
  expect(run.args.join(' ')).toContain('--memory 512m --memory-swap 512m');
  expect(run.args).toContain(testDatabaseImage(policy));
  made.end();
  expect(asked.at(-1)!.args).toEqual(['rm', '-f', '-v', run.args[run.args.indexOf('--name') + 1]!]);
});

test('what cannot be started is not measured, and nothing is left behind', async () => {
  const none = fake({ fails: 'info' });
  expect(await throwAwayPostgres(none.deps, policy)).toEqual({ notMeasured: 'no docker on this server' });
  expect(await throwAwayPostgres(fake({ fails: 'image' }).deps, policy)).toEqual({ notMeasured: `the PostgreSQL image is not on ${hostname()}` });
  expect(await throwAwayPostgres(fake({ ends: 125, answers: async () => 'REFUSED' }).deps, policy)).toEqual({ notMeasured: `the test database did not start on ${hostname()}` });
  const refused = fake({ refuses: () => 'this is HQ' });
  expect(await throwAwayPostgres(refused.deps, policy)).toEqual({ notMeasured: 'this is HQ' });
  expect(refused.asked).toEqual([]);
  let clock = 0;
  const silent = fake({ answers: async () => 'REFUSED', now: () => (clock += 60_000) });
  expect(await throwAwayPostgres(silent.deps, policy)).toEqual({ notMeasured: 'the test database did not answer within 60 s: REFUSED' });
  expect(silent.asked.at(-1)!.args[0]).toBe('rm');
});

test('a port that somebody took first is changed, with a new name and a new password', async () => {
  let asks = 0;
  const { asked, deps } = fake({ ends: 1, answers: async () => asks++ ? null : 'REFUSED' });
  expect('url' in await throwAwayPostgres(deps, policy)).toBe(true);
  const runs = asked.filter(x => x.args[0] === 'run');
  expect(runs.length).toBe(2);
  expect(new Set(runs.map(x => x.args[x.args.indexOf('--name') + 1])).size).toBe(2);
  expect(new Set(runs.map(x => x.env!.POSTGRES_PASSWORD)).size).toBe(2);
  const never = await throwAwayPostgres(fake({ ends: 1, answers: async () => 'REFUSED' }).deps, policy);
  expect(never).toEqual({ notMeasured: 'the test database ended by itself on 3 ports: REFUSED' });
});

test('only a database whose own process is gone, or that is too old, is removed', () => {
  const id = (c: string) => c.repeat(64), now = 100 * 60_000, old = now - 46 * 60_000;
  const rows = [`${id('a')} ${process.pid}-777-${now}-aa`, `${id('b')} ${process.pid}-111-${now}-bb`, `${id('c')} 4000000-5-${now}-cc`, `${id('d')} something else`, `${id('e')} ${process.pid}-777-${old}-ee`].join('\n');
  const { asked, deps } = fake({ rows, now: () => now });
  const left = [id('b'), id('c'), id('e')];
  expect(removeLeftTestDatabases({ apply: false }, deps, policy)).toEqual({ removed: left, kept: 2 });
  expect(asked.filter(x => x.args[0] === 'rm')).toEqual([]);
  expect(asked[0]!.args).toContain('name=^elanous-test-database-');
  expect(removeLeftTestDatabases({ apply: true }, deps, policy)).toEqual({ removed: left, kept: 2 });
  expect(asked.filter(x => x.args[0] === 'rm').map(x => x.args[3]!)).toEqual(left);
});

const machine = liveTestDatabaseDeps.refuses() === null && liveTestDatabaseDeps.docker(['image', 'inspect', testDatabaseImage(policy)], 20_000).status === 0;
test.skipIf(!machine)('two at the same time never meet', async () => {
  const [a, b] = await Promise.all([throwAwayPostgres(), throwAwayPostgres()]);
  try {
    if (!('url' in a) || !('url' in b)) throw new Error('not started');
    const x = new URL(a.url), y = new URL(b.url);
    expect(x.port).not.toBe(y.port);
    y.password = x.password;
    expect(await liveTestDatabaseDeps.answers(y.toString())).not.toBeNull();
  } finally { for (const one of [a, b]) if ('end' in one) one.end(); }
}, 240_000);
test.skipIf(!machine)('a real one answers here and is gone afterwards', async () => {
  const made = await throwAwayPostgres();
  if (!('url' in made)) throw new Error(made.notMeasured);
  try {
    expect(await liveTestDatabaseDeps.answers(made.url)).toBeNull();
    expect(await liveTestDatabaseDeps.answers(made.url.replace(/:[0-9a-f]{48}@/, ':wrong@'))).not.toBeNull();
  } finally { made.end(); }
  expect(await liveTestDatabaseDeps.answers(made.url)).not.toBeNull();
}, 240_000);
test.skipIf(!machine)('it goes with the run that started it, also when that run is killed', async () => {
  const code = `const m = await (await import(${JSON.stringify(join(import.meta.dir, 'index.ts'))})).throwAwayPostgres(); console.log('url' in m ? m.url : 'none ' + m.notMeasured); setInterval(() => {}, 1000);`;
  const run = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
  const url = await new Promise<string>(done => run.stdout.once('data', (text: Buffer) => done(text.toString().trim())));
  expect(await liveTestDatabaseDeps.answers(url)).toBeNull();
  run.kill('SIGKILL');
  for (let n = 0; n < 60 && await liveTestDatabaseDeps.answers(url) === null; n++) await Bun.sleep(500); // wait-reason: the container needs a moment to see that its run is gone
  expect(await liveTestDatabaseDeps.answers(url)).not.toBeNull();
}, 240_000);
