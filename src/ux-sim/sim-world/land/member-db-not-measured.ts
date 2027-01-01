// A database test on a server without PostgreSQL is neither green nor red: it says «not measured here». Asked of the real test entrance.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
const CHILD_MS = 60_000;
const NOWHERE = 'postgres://postgres@127.0.0.1:1/postgres', ELSEWHERE = 'postgres://postgres@db.example.invalid:5432/postgres';

export function askDatabaseTest(ctx: SimWorldScenarioContext, file: string): SimWorldScenarioOutcome {
  const run = (MEMBER_DB_TEST_URL: string) => {
    const r = spawnSync(process.execPath, ['test', file], { cwd, env: { ...process.env, MEMBER_DB_TEST_URL, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: CHILD_MS });
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    const count = (word: string) => Number(new RegExp(`^\\s*(\\d+) ${word}\\s*$`, 'm').exec(text)?.[1] ?? 0);
    return { status: r.status, text, skipped: count('skip'), failed: count('fail'), named: (text.match(/\(skip\) not measured here/g) ?? []).length };
  };
  const none = run('');
  ctx.recorder.event('database-test', { file, at: 'none', status: none.status, skipped: none.skipped, named: none.named });
  if (none.status !== 0 || none.failed || !none.skipped || none.named !== none.skipped) return simWorldFailure(`without a database every test must say «not measured here»: ${none.text.slice(-1500)}`, 'not named');
  const silent = run(NOWHERE);
  ctx.recorder.event('database-test', { file, at: 'no answer', status: silent.status, failed: silent.failed });
  if (silent.status !== 1 || !silent.failed || silent.named) return simWorldFailure(`a given database that does not answer must be red: ${silent.text.slice(-1500)}`, 'no answer');
  const elsewhere = run(ELSEWHERE);
  ctx.recorder.event('database-test', { file, at: 'another machine', status: elsewhere.status });
  if (elsewhere.status === 0 || !elsewhere.text.includes('must be a PostgreSQL on 127.0.0.1')) return simWorldFailure(`a database of another machine must be refused: ${elsewhere.text.slice(-1500)}`, 'another machine');
  return { ok: true };
}
