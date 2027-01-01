import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lineOverwrites, overwrites } from './overwrites.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'overwrites-')));
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
for (const file of ['full', 'other', 'with space', 'box/other', 'project/src']) { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), 'x'); }
writeFileSync(join(dir, 'empty'), '');
const sort = (lines: string[]) => lines.map((line) => [line, lineOverwrites(line, dir)]);

test('a file with something in it, or a target nobody can read from the line, needs the finger', () => {
  const lines = ['echo a > full', 'echo a >| full', 'echo a 1> full', 'cat empty &> full', 'echo a > "with space"', "echo a > 'with space'", 'echo a > with\\ space', 'echo a > $F', 'echo a > ful*', 'echo a > "$HOME/x"', 'cp empty full', 'cp -f empty full', 'cp other box', 'cp -r project box',
    'mv empty full', 'mv empty other box', 'install empty full', 'ln -sf empty full', 'tee full', 'ls | tee full', 'truncate -s 0 full', 'dd if=/dev/zero of=full', "sed -i '' s/a/b/ full", 'perl -pi -e s/a/b/ full', 'curl -s x -o full', 'curl -sO x', 'wget -O full x',
    'git checkout -- full', 'git restore full', 'git stash drop', 'tar xf a.tar', 'unzip a.zip', 'rsync -a a/ b/', 'cd box && echo a > other', 'cd "$X" && make', "bash -c 'echo a > full'", 'sh -c "$X"', "node -e 'require(\"fs\").writeFileSync(\"full\", \"\")'", "python3 -c 'open(f\"{x}\",\"w\")'",
    'echo $(date) > full', 'cat <<E > full\nx\nE', 'find . -exec cp a b \\;', '$CMD a', 'echo a && echo b > full', 'env A=1 cp empty full', 'touch full; : > full'];
  expect(sort(lines)).toEqual(lines.map((line) => [line, true]));
});

test('what loses nothing does not', () => {
  const lines = ['echo a >> full', 'echo a > empty', 'echo a > new', 'echo a > /dev/null', 'ls full 2>/dev/null', 'ls 2>&1', 'cp full new', 'cp full empty', 'cp -n other full', 'mv full new', 'cp full box', 'tee -a full', 'mkdir x', 'touch full', 'chmod +x full', 'ls | grep x', 'curl -s x', 'curl -d @full x', 'curl -o new x',
    'git commit -m "a > full"', 'git checkout main', 'npm install', 'bun run build', "python3 -c 'print(1)'", "python3 -c 'open(\"new\",\"w\").write(\"a\")'", "python3 -c 'print(open(\"full\").read())'", 'echo "a > full"', "echo 'cp empty full'", 'cat < full', 'sed s/a/b/ full', "bash -c 'echo a >> full'", '# echo a > full', 'cd box && echo a > new', 'echo $HOME'];
  expect(sort(lines)).toEqual(lines.map((line) => [line, false]));
});

test('a file the computer did not let an unknown program write counts, unless the line only adds to it', () => {
  const full = join(dir, 'full');
  expect([lineOverwrites('./tool', dir, full), lineOverwrites('./tool', dir, 'full'), lineOverwrites('./tool', dir, join(dir, 'empty')), lineOverwrites('./tool >> full', dir, full), lineOverwrites('chmod +x full', dir, full)]).toEqual([true, true, false, false, false]);
});

test('the file tools: replacing yes, a new or an empty file and an edit no', () => {
  const write = (file_path: string) => overwrites('Write', { file_path, content: '' }, dir);
  expect([write('full'), write(join(dir, 'full')), write('new'), write('empty'), overwrites('Write', {}, dir)]).toEqual([true, true, false, false, true]);
  expect(overwrites('Edit', { file_path: 'full', old_string: 'x', new_string: '' }, dir)).toBe(false);
  const patch = (text: string) => overwrites('apply_patch', { patch: `*** Begin Patch\n${text}\n*** End Patch` }, dir);
  expect([patch('*** Add File: full\n+a'), patch('*** Add File: new\n+a'), patch('*** Update File: full\n@@\n-x\n+y'), patch('*** Delete File: full')]).toEqual([true, false, false, true]);
  expect([overwrites('exec_command', { command: ['bash', '-lc', 'echo a > full'] }, dir), overwrites('exec_command', { command: ['cp', 'empty', 'full'] }, dir), overwrites('Bash', { command: 'echo a > other', cwd: 'box' }, dir), overwrites('WebFetch', { url: 'x' }, dir)]).toEqual([true, true, true, false]);
});
