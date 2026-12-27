// GRID-BODY-SKILLS: a body works by the skill its envelope names; a skill that is not there, or is another one, starts no body.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { checkSkillPins, resolveSkillPins } from '../../../kit/grid/skills.js';
import { goalOfJob } from '../../../kit/grid/carry.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { chunkOf } from '../fleet/grid-borrows.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const manifest = (ids: readonly string[], more: object = {}): string => JSON.stringify({ version: '1.2.3', contributes: { skills: ids.map(id => ({ id, path: `./skills/${id}/SKILL.md` })), ...more } });
const pinOf = (name: string, text: string) => ({ name, version: '1.2.3', sha256: createHash('sha256').update(text).digest('hex') });
const lines = (text: string): string[] => text.split('\n').map(l => `\n| ${l}`);
// Headings, fences and the end mark of an answer inside a skill, blank lines at its end.
const TEXT = '# How to repair\n\n## CONTRACT\n```\nGRID_END\n```\nRead helper.md first.  \n\n\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-BODY-SKILLS', title: 'A body gets the skill its envelope names, and one that is missing or changed starts no body',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    mkdirSync(repo, { recursive: true }); git('init', '-q', '-b', 'main');
    const put = (files: Readonly<Record<string, string>>): string => {
      for (const [file, text] of Object.entries(files)) { const at = join(repo, 'plugins', 'demo', file); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); }
      git('add', '-A'); git('commit', '-qm', 'plugins'); return git('rev-parse', 'HEAD');
    };
    const run = async (name: string, base: string, envelopes: readonly WorkEnvelope[]) => {
      const at = join(ctx.universeRoot, name), goals: string[] = []; mkdirSync(at);
      writeFileSync(join(at, 'chunk.json'), JSON.stringify({ batch: name, captain: 'captain', base, places: 1, tries: 1, envelopes }));
      writeFileSync(join(at, 'lease.json'), JSON.stringify({ batch: name, captain: 'captain', until: 100 }));
      const end = await captainHere(at, repo, { now: () => 1, see: async () => new Map(), batch: async goal => { goals.push(goal.goal); return [{ id: goal.id, state: 'failed', summary: 'body failed' }]; } });
      return { goals, why: (e: WorkEnvelope): string => end.left.find(l => l.envelope === envelopeId(e))?.why ?? '' };
    };
    const real = pinOf('demo', TEXT), first = envelope({ skills: [real] }), second = envelope({ skills: [real], do: 'The second piece on src/list.ts.' }), plain = envelope({ skills: [], do: 'Repair the plain task in src/list.ts.' });
    const there = put({ 'plugin.json': manifest(['demo']), 'skills/demo/SKILL.md': TEXT });
    // Later the folder holds another text: the start commit of the chunk counts.
    writeFileSync(join(repo, 'plugins/demo/skills/demo/SKILL.md'), 'changed\n');
    const got = await run('there', there, [first, second]);
    assert.ok(got.goals.length > 0, `a skill that is in the repository must not keep a body from starting: ${got.why(first)}`);
    assert.ok(got.goals[0]!.includes(lines(TEXT).join('')), 'the body does not read the whole text of the skill');
    assert.equal(got.goals[0]!.split('| # How to repair').length, 2, 'two pieces with one skill read it once');
    assert.ok(got.goals[0]!.includes('plugins/demo/skills/demo'), 'the body is told where the other files of the skill are');
    assert.equal(got.goals[0]!.match(/^## CONTRACT/gmu)?.length, 1, 'the contract of the goal stays the only one');
    const refused = async (name: string, base: string, pin: WorkEnvelope['skills'][number], words: RegExp): Promise<void> => {
      const e = envelope({ skills: [pin] }), no = await run(name, base, [e]);
      ctx.recorder.event('skill-refused', { name, starts: no.goals.length }); assert.deepEqual([no.goals.length, words.test(no.why(e))], [0, true], `${name}: ${no.why(e)}`);
    };
    await refused('gone', there, { ...real, name: 'not-there' }, /refused before it started: skill not-there is missing/u);
    await refused('version', there, { ...real, version: '1.2.4' }, /skill demo version does not match/u);
    await refused('changed', put({}), real, /skill demo hash does not match/u);
    await refused('keyed', put({ 'plugin.json': manifest(['demo'], { connectors: [{ required: true, fields: [{ name: 'apiKey', secret: true }] }] }), 'skills/demo/SKILL.md': TEXT }), real, /skill demo is unusable: it requires a key/u);
    const long = 'x'.repeat(70_000); await refused('long', put({ 'plugin.json': manifest(['demo']), 'skills/demo/SKILL.md': long }), pinOf('demo', long), /its skills take \d+ characters/u);
    mkdirSync(join(repo, 'plugins/demo/skills/linked')); symlinkSync('../demo/SKILL.md', join(repo, 'plugins/demo/skills/linked/SKILL.md'));
    await refused('linked', put({ 'plugin.json': manifest(['demo', 'linked']) }), pinOf('linked', '../demo/SKILL.md'), /skill linked is missing/u);
    // One bad piece does not hold the other on the same file.
    const bad = envelope({ skills: [{ ...real, sha256: 'a'.repeat(64) }] }), mixed = await run('mixed', there, [bad, plain]);
    assert.deepEqual(mixed.goals.map(g => [g.includes(envelopeId(plain)), g.includes(envelopeId(bad))]), [[true, false]]);
    assert.match(mixed.why(bad), /refused before it started/u); assert.doesNotMatch(mixed.why(plain), /refused before it started/u);
    const reversed = await run('mixed-reversed', there, [plain, bad]);
    assert.deepEqual(reversed.goals.map(g => [g.includes(envelopeId(plain)), g.includes(envelopeId(bad))]), [[true, false]]);
    assert.match(reversed.why(bad), /hash does not match/u);
    assert.doesNotMatch(reversed.why(plain), /refused before it started/u);
    const validMixed = await run('mixed-valid', there, [first, plain]);
    assert.deepEqual(validMixed.goals.map(g => [g.includes(envelopeId(first)), g.includes(envelopeId(plain)), g.includes(lines(TEXT).join(''))]), [[true, true, true]]);
    // Two skills that are too long together, on the same file: two bodies, each with its own.
    const half = (mark: string): string => mark.repeat(40_000), one = envelope({ skills: [pinOf('demo', half('a'))] }), other = envelope({ skills: [pinOf('other', half('b'))], do: 'The second piece on src/list.ts.' });
    const two = await run('two', put({ 'plugin.json': manifest(['demo', 'other']), 'skills/demo/SKILL.md': half('a'), 'skills/other/SKILL.md': half('b') }), [one, other]);
    assert.deepEqual(two.goals.map(g => [g.includes(half('a')), g.includes(half('b'))]), [[true, false], [false, true]], `${two.why(one)} ${two.why(other)}`);
    return { ok: true as const };
  },
}, {
  id: 'GRID-BODY-SKILLS-BORROWED', title: 'A body on a borrowed server reads the same skill as one beside the captain',
  async run(ctx) {
    const c = await chunkOf(ctx.universeRoot, 'taught', { files: { 'plugins/demo/plugin.json': manifest(['demo']), 'plugins/demo/skills/demo/SKILL.md': TEXT }, work: i => envelope({ do: `Make piece ${i}.`, write: [`src/p${i}.ts`], skills: [pinOf('demo', TEXT)] }) });
    const end = await c.run(), away = c.w.goals.map(g => (JSON.parse(g) as { goal: string }).goal);
    ctx.recorder.event('taught', { done: end.done, away: away.length });
    assert.equal(end.done, 12, JSON.stringify(end.left).slice(0, 400)); assert.ok(away.length > 0, 'no body ran on a borrowed server');
    for (const goal of away) assert.equal(goal.split(lines(TEXT).join('')).length, 2, 'a body on a borrowed server does not read the skill once and whole');
    return { ok: true as const };
  },
}, {
  id: 'GRID-SAME-FILES-ONE-LINE', title: 'Two pieces on one file whose skills are too long together work one after the other, and no change is left out',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), half = (mark: string): string => mark.repeat(40_000);
    const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const files = { 'src/list.ts': 'one: old\ntwo: old\n', 'plugins/demo/plugin.json': manifest(['demo', 'other']), 'plugins/demo/skills/demo/SKILL.md': half('a'), 'plugins/demo/skills/other/SKILL.md': half('b') };
    for (const [file, text] of Object.entries(files)) { const at = join(repo, file); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); }
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start'); const base = git(repo, 'rev-parse', 'HEAD');
    const run = async (name: string, long: boolean, reds: Readonly<Record<'one' | 'two', number>>) => {
      const of = (piece: 'one' | 'two', mark: string) => envelope({ do: `Change line ${piece} of src/list.ts.`, skills: long ? [pinOf(piece === 'one' ? 'demo' : 'other', half(mark))] : [] }), pieces = { one: of('one', 'a'), two: of('two', 'b') } as const, names = ['one', 'two'] as const;
      const dir = join(ctx.universeRoot, name), chunk = { batch: name, captain: 'captain', base, places: 2, tries: 2, envelopes: [pieces.one, pieces.two] }, looks = { one: 0, two: 0 }, asked: { base: string; goal: string; does: string }[] = [];
      mkdirSync(dir); writeFileSync(join(dir, 'chunk.json'), JSON.stringify(chunk)); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: name, captain: 'captain', until: 100 }));
      const end = await captainHere(dir, repo, { now: () => 1,
        see: async (_, e) => { const no = looks[e.do === pieces.one.do ? 'one' : 'two']++ < reds[e.do === pieces.one.do ? 'one' : 'two']; return new Map(e.done.map(d => [d.id, { state: no ? 'red' as const : 'green' as const, by: no ? 'it is not finished' : 'seen' }])); },
        batch: async goal => {
          const mine = names.filter(n => goal.goal.includes(envelopeId(pieces[n]))), n = asked.push({ base: goal.base, goal: goal.goal, does: mine.join('+') }), body = `${name}-${n}`, folder = join(ctx.universeRoot, body);
          git(repo, 'worktree', 'add', '-q', '-b', body, folder, goal.base); const at = join(folder, 'src/list.ts');
          writeFileSync(at, mine.reduce((text, m) => text.replace(new RegExp(`^${m}: .*$`, 'mu'), `${m}: new ${n}`), readFileSync(at, 'utf8'))); git(folder, 'commit', '-qam', body);
          return [{ id: goal.id, state: 'done', summary: `CODE ${body} ${goal.base}..${git(folder, 'rev-parse', 'HEAD')}`, reply: mine.map(m => [`GRID_RECEIPT ${envelopeId(pieces[m])}`, ...pieces[m].done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n')).join('\n'), answeredBy: [{ provider: 'codex', model: 'fixture' }] }];
        } });
      const branch = git(repo, 'show', `refs/heads/grid/${name}:src/list.ts`).replace(/\n+/gu, ' '); ctx.recorder.event('one-line', { name, bodies: asked.length, done: end.done, branch });
      return { chunk, pieces, asked, seen: [end.done, asked.map(a => a.does).join(' '), branch] as const, left: JSON.stringify(end.left).slice(0, 400) };
    };
    // Cut apart by their skills: the second starts when the first is settled, on what it changed.
    const apart = await run('apart', true, { one: 1, two: 0 }); assert.deepEqual(apart.seen, [2, 'one one two', 'one: new 2 two: new 3'], apart.left);
    // The first never gets done: the second does not carry its change along.
    const failed = await run('failed', true, { one: 9, two: 0 }); assert.deepEqual(failed.seen, [1, 'one one two', 'one: old two: new 3'], failed.left);
    // One body did both and both are tried again: the second try of the one goes on from the second try of the other.
    const again = await run('again', false, { one: 1, two: 1 }); assert.deepEqual(again.seen, [2, 'one+two one two', 'one: new 2 two: new 3'], again.left);
    // HQ builds the same goal again when the second piece goes to a borrowed server.
    const second = apart.asked[2]!, away = goalOfJob(repo, apart.chunk, { name: 'j', seat: 's', epoch: 1, residence: 'r', goal: { id: 'x', base: second.base }, pieces: [envelopeId(apart.pieces.two)], why: 'Another piece on the same files is done, and its commits are here. Keep what they changed.' });
    assert.ok('goal' in away, 'HQ refuses to send the second piece to a borrowed server'); assert.equal(away.goal, second.goal, 'the body on a borrowed server reads another goal');
    return { ok: true as const };
  },
}, {
  id: 'GRID-FINISHED-PIECE-HOLDS-ITS-GROUP', title: 'A captain that takes over gives one body the pieces a finished piece holds together',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'taken-over'), git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (folder: string, files: Readonly<Record<string, string>>, title: string): string => { for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, file)), { recursive: true }); writeFileSync(join(folder, file), text); } git(folder, 'add', '-A'); git(folder, 'commit', '-qm', title); return git(folder, 'rev-parse', 'HEAD'); };
    mkdirSync(repo); git(repo, 'init', '-q', '-b', 'main'); const base = put(repo, { 'src/x.ts': 'x: old\n', 'src/y.ts': 'y: old\n' }, 'start');
    const piece = (name: string, write: readonly string[]) => envelope({ do: `Do piece ${name}.`, write, skills: [] }), a = piece('a', ['src/x.ts']), b = piece('b', ['src/x.ts', 'src/y.ts']), c = piece('c', ['src/y.ts']);
    // The captain before finished b.
    const before = join(ctx.universeRoot, 'before'); git(repo, 'worktree', 'add', '-q', '-b', 'before', before, base); const head = put(before, { 'src/x.ts': 'x: by b\n', 'src/y.ts': 'y: by b\n' }, 'piece b');
    mkdirSync(dir); writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'held', captain: 'captain', base, places: 2, tries: 1, envelopes: [a, b, c] })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'held', captain: 'captain', until: 100 }));
    writeFileSync(join(dir, 'receipts.jsonl'), `${JSON.stringify({ settled: 'taken', envelope: envelopeId(b), head })}\n`);
    const asked: { does: string; base: string }[] = [], named = { a, c };
    const end = await captainHere(dir, repo, { now: () => 1, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green' as const, by: 'seen' }])), batch: async goal => {
      const mine = (['a', 'c'] as const).filter(n => goal.goal.includes(envelopeId(named[n]))), n = asked.push({ does: mine.join('+'), base: goal.base }), folder = join(ctx.universeRoot, `held-${n}`); git(repo, 'worktree', 'add', '-q', '-b', `held-${n}`, folder, goal.base);
      const made = put(folder, Object.fromEntries(mine.map(m => m === 'a' ? ['src/x.ts', 'x: by b and a\n'] : ['src/y.ts', 'y: by b and c\n'])), mine.join('+'));
      return [{ id: goal.id, state: 'done', summary: `CODE held-${n} ${goal.base}..${made}`, reply: mine.map(m => [`GRID_RECEIPT ${envelopeId(named[m])}`, ...named[m].done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n')).join('\n'), answeredBy: [{ provider: 'codex', model: 'fixture' }] }];
    } });
    ctx.recorder.event('held', { asked, done: end.done });
    assert.deepEqual(asked, [{ does: 'a+c', base: head }], 'two bodies go on side by side from the commit of the finished piece');
    assert.deepEqual(['x', 'y'].map(f => git(repo, 'show', `refs/heads/grid/held:src/${f}.ts`)), ['x: by b and a', 'y: by b and c'], JSON.stringify(end.left).slice(0, 400));
    return { ok: true as const };
  },
}, {
  id: 'GRID-BODY-SKILLS-ORIGINAL', title: 'A body refuses skills it cannot safely load',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'chunk'), repo = join(ctx.universeRoot, 'repo'), plugin = join(repo, 'plugins', 'demo');
    mkdirSync(join(plugin, 'skills', 'demo'), { recursive: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ version: '1.2.3', contributes: { skills: [{ id: 'demo', path: './skills/demo/SKILL.md' }] } }));
    writeFileSync(join(plugin, 'skills', 'demo', 'SKILL.md'), 'hello\n');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    const pin = { name: 'demo', version: '1.2.3', sha256: '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03' };
    assert.equal(checkSkillPins(repo, [pin]), null);
    const snapshot = resolveSkillPins(repo, [pin]);
    if (!snapshot.ok) throw new Error(snapshot.reason);
    writeFileSync(join(plugin, 'skills', 'demo', 'SKILL.md'), 'changed\n');
    assert.equal(snapshot.skills[0]?.bytes.toString('utf8'), 'hello\n', 'the validated bytes survive a source change');
    assert.equal(checkSkillPins(repo, [{ ...pin, version: '1.2.4' }]), 'skill demo version does not match');
    writeFileSync(join(plugin, 'skills', 'demo', 'SKILL.md'), 'hello\n');
    writeFileSync(join(plugin, 'plugin.json'), JSON.stringify({ version: '1.2.3', contributes: { skills: [{ id: 'demo', path: './skills/demo/SKILL.md' }], connectors: [{ required: true, fields: [{ name: 'apiKey', secret: true }] }] } }));
    assert.equal(checkSkillPins(repo, [pin]), 'skill demo is unusable: it requires a key');
    git('add', '-A'); git('commit', '-qm', 'keyed'); const keyedBase = git('rev-parse', 'HEAD');
    const keyedDir = join(ctx.universeRoot, 'keyed'); mkdirSync(keyedDir);
    writeFileSync(join(keyedDir, 'chunk.json'), JSON.stringify({ batch: 'keyed', captain: 'captain', base: keyedBase, places: 1, tries: 1, envelopes: [envelope({ skills: [pin] })] }));
    writeFileSync(join(keyedDir, 'lease.json'), JSON.stringify({ batch: 'keyed', captain: 'captain', until: 100 }));
    let keyStarts = 0;
    const keyed = await captainHere(keyedDir, repo, { now: () => 1, see: async () => new Map(), batch: async () => { keyStarts++; return []; } });
    assert.equal(keyStarts, 0);
    assert.match(keyed.left[0]?.why ?? '', /skill demo is unusable: it requires a key/u);
    const bad = { ...pin, sha256: 'a'.repeat(64) };
    const e = envelope({ skills: [bad] });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'batch', captain: 'captain', base: keyedBase, places: 1, tries: 1, envelopes: [e] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'batch', captain: 'captain', until: 100 }));
    let starts = 0;
    const result = await captainHere(dir, repo, { now: () => 1, see: async () => new Map(), batch: async () => { starts++; return []; } });
    assert.equal(starts, 0, 'a body must not start with a mismatched skill');
    assert.match(result.left[0]?.why ?? '', /refused before it started: skill demo hash does not match/u);
    ctx.recorder.event('skill-refused', { starts });
    return { ok: true as const };
  },
}];
