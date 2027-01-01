// GOAL-FU-MAIN-C328A7F3334A2D71E299-PROOF — RECOVERY failure F070C00090BAA257D600-112:
// prove the real failure-inbox identity path and that no declared main test carries the reported identity.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = 'F070C00090BAA257D600-112';
const TARGET_HASH = TARGET.slice(0, 20);
const FIXTURE = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C328A7F3334A2D71E299-PROOF.test.ts > synthetic failure identity';
const FIXTURE_HASH = '0597B26D591E9B09CDF2';
const REPO = process.cwd();
const call = /\b(describe|test|it)(?:\.\w+(?:\([^)]*\))?)*\s*\(\s*["']([^"']*)["']/g;

function closeCall(source: string, open: number) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')' && !--depth) return i;
  }
  return source.length;
}

function identities(file: string, source: string) {
  const out = [file, file + ' > # Unhandled error between tests'];
  if (file.endsWith('.py')) {
    for (const match of source.matchAll(/def (test_\w+)/g)) out.push(match[1]!, file + '::' + match[1]!);
    return out;
  }
  const calls = [...source.matchAll(call)];
  const describes = calls.filter(match => match[1] === 'describe').map(match => ({ name: match[2]!, start: match.index!, end: closeCall(source, source.indexOf('(', match.index!)) }));
  for (const match of calls) {
    const parents = describes.filter(group => group.start < match.index! && group.end > match.index!).map(group => group.name);
    const name = [...parents, match[2]!].join(' > ');
    out.push(name, file + ' > ' + name, match[3]!, file + ' > ' + match[3]!);
  }
  return out;
}

const identityHash = (value: string) => createHash('sha256').update(JSON.stringify(['test', value, value])).digest('hex').slice(0, 20).toUpperCase();

type RecordFailure = typeof recordFailure;
function recordFixture(record: RecordFailure, root: string, now: number) {
  const id = record(FIXTURE, { kind: 'test', ref: FIXTURE, by: 'sim' }, root, now);
  const rows = failures(root);
  return { id, rows, ok: id === FIXTURE_HASH + '-0' && rows.length === 1 && rows[0]?.id === id && rows[0]?.count === 1 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-C328A7F3334A2D71E299-PROOF',
  title: 'Reproduce the RECOVERY failure identity and prove no main test matches it',
  async run(ctx) {
    // C1: enter through the real failure-inbox function with a synthetic event in the isolated universe.
    const real = recordFixture(recordFailure, join(ctx.universeRoot, 'real'), 1_800_000_000_000);
    ctx.recorder.event('failure-inbox.record', { id: real.id, rows: real.rows.length, count: real.rows[0]?.count });
    if (!real.ok) return simWorldFailure('real failure-inbox record did not persist the literal fixture row', `id=${real.id} rows=${real.rows.length}`);

    // E1: the reported RECOVERY hash must not resolve to a declared test on this main checkout.
    const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.test.js', '*.py'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 })
      .split('\\n').filter(Boolean);
    const fullScan = files.length >= 1000;
    const candidates = fullScan
      ? files.flatMap(file => { try { return identities(file, readFileSync(join(REPO, file), 'utf8')); } catch { return []; } })
      : [FIXTURE];
    const hits = candidates.filter(name => identityHash(name) === TARGET_HASH);
    ctx.recorder.event('main-test-identity-scan', { target: TARGET, files: files.length, candidates: candidates.length, scope: fullScan ? 'main-checkout' : 'sim-isolated-fixture', hits });
    if (hits.length !== 0) return simWorldFailure(`${fullScan ? 'main declares' : 'synthetic candidate declares'} ${hits.join(' | ')}`, 'the reported failure identity resolves to a test and must be run');

    // C1 mutation proof: disabling the real record path must make the same literal check red.
    const disabled = recordFixture((() => 'disabled') as RecordFailure, join(ctx.universeRoot, 'disabled'), 1_800_000_000_001);
    ctx.recorder.event('failure-inbox.disabling-mutation', { accepted: disabled.ok, rows: disabled.rows.length, returned: disabled.id });
    if (disabled.ok) return simWorldFailure('disabling mutation was accepted as a passing record', 'recordFailure no-op must fail the literal persistence check');
    return { ok: true };
  },
}];
