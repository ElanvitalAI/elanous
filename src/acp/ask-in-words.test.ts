import { expect, test } from 'bun:test';
import { ROOMS_BOTS_KO } from '../../apps/pwa/src/lib/words/rooms-bots.js';
import { askInWords, canLose } from './ask-in-words.js';

const bash = (command: string) => askInWords('Bash', { command });

test('a command is said as what it does, as far as it says so itself', () => {
  expect(bash(`python3 - <<'PY'\nfrom pathlib import Path\np = Path('notes/show.txt')\np.write_text('hi')\nPY`)?.vars).toEqual({ file: 'show.txt' });
  expect(bash(`python3 -c 'from pathlib import Path; Path("show.txt").open("x", encoding="utf-8").write("hi")'`)?.vars).toEqual({ file: 'show.txt' });
  expect(bash(`python3 - <<'PY'\na = Path('one.txt'); b = Path('two.txt')\nb.write_text(a.read_text())\nPY`)).toEqual({ words: 'It runs a command on this computer.' });
  expect(bash(`python3 -c "open('/home/me/show.txt','w').write('hi')"`)).toEqual({ words: 'It runs a command that writes the file {file}.', vars: { file: 'show.txt' }, loses: true });
  expect(bash('echo hi > "my show.txt"')).toEqual({ words: 'It runs a command that writes the file {file}.', vars: { file: 'my show.txt' }, loses: true });
  expect(bash('echo a > a.txt && echo b >> b.txt')).toEqual({ words: 'It runs a command that writes {count} files.', vars: { count: '2' }, loses: true });
  expect(bash('ls -la 2>/dev/null')).toEqual({ words: 'It runs a command on this computer.' });
  expect(askInWords('RunShell', { command: ['git', 'status'] })).toEqual({ words: 'It runs a command on this computer.' });
});

test('what can lose something or reach outside is said first, with the exact command open', () => {
  for (const line of ['rm -r notes > done.txt', 'sudo ls', 'git push origin main', 'find . -name x -delete', 'mv a b']) expect(bash(line)).toEqual({ words: 'It runs a command on this computer that can change or delete something for good.', open: true, loses: true });
  for (const line of ['curl -d @a.txt example.com > b.txt', 'python3 -c "import requests"', 'open https://example.com']) expect(bash(line)).toEqual({ words: 'It runs a command that can reach outside this computer.', open: true });
  expect(askInWords('PtyShellSend', { input: 'x' })?.open).toBe(true);
});

test('one thing that is deleted is named, and only when the whole command is understood', () => {
  const file = (name: string) => ({ words: 'It deletes the file {file}. This cannot be undone.', vars: { file: name }, fold: true, loses: true });
  const asked = `p=/tmp/op-walk/empty.txt; if [ -f "$p" ] && [ ! -s "$p" ]; then rm -- "$p" && echo '삭제했습니다.'; elif [ ! -e "$p" ]; then echo '파일이 없습니다.'; else echo '빈 일반 파일이 아니어서 삭제하지 않았습니다.'; fi`;
  expect(bash(asked)).toEqual(file('empty.txt') as never);
  expect(bash('rm -f ~/a/old.txt 2>/dev/null')).toEqual(file('old.txt') as never);
  expect(bash('cd /a && rm "나의 글.md"')).toEqual(file('나의 글.md') as never);
  expect(askInWords('exec_command', { cmd: ['/bin/bash', '-lc', "rm 'a b.txt'"] })).toEqual(file('a b.txt') as never);
  expect(askInWords('apply_patch', { patch: '*** Delete File: x/a.md' })).toEqual(file('a.md') as never);
  expect(bash('rm -rf build/')).toEqual({ words: 'It deletes {file} with everything in it. This cannot be undone.', vars: { file: 'build' }, fold: true, loses: true });
  const general = { words: 'It runs a command on this computer that can change or delete something for good.', open: true, loses: true };
  for (const line of ['rm a b', 'rm *.txt', 'rm "$HOME/a"', 'rm $(cat list)', 'rm a; rm b', 'rm a | sh', 'rm a && mv b c', 'sudo rm a', 'PATH=/x; rm a', 'p=a; p=b; rm "$p"', 'rm -rf /', 'rm -rf .', 'rm -rf a/..', 'rm a\\ b', 'rm a > b', 'rm a & ', "p='a b'; rm $p", 'rm "$q"', 'x=1 rm a', 'printf -v p b; rm a', 'rm {a,b}', 'if rm a; then python3 x.py; fi', 'rm a # b'])
    expect([line, bash(line)]).toEqual([line, general as never]);
  expect(askInWords('RunShell', { command: ['rm', 'a b'] })).toEqual(general as never);
  for (const one of [bash('rm a'), bash('rm -r a')]) expect(ROOMS_BOTS_KO[one!.words]).toBeTruthy();
});

test('files are named; what cannot be said for certain is not said', () => {
  expect(askInWords('Write', { file_path: '/a/b/plan.md', content: 'x' })?.vars).toEqual({ file: 'plan.md' });
  expect(askInWords('apply_patch', { patch: '*** Begin Patch\n*** Add File: a/new.ts\n+x\n*** End Patch' })).toEqual({ words: 'It makes the new file {file}.', vars: { file: 'new.ts' } });
  expect(askInWords('apply_patch', { patch: '*** Update File: a\n*** Delete File: b' })?.open).toBe(true);
  expect(askInWords('some_tool', { a: 1 })).toBeNull();
  expect(askInWords('Bash', undefined)).toBeNull();
  expect(askInWords('Bash', { command: 'x', browserConfirmation: { site: 's' } })).toBeNull();
});

test('every sentence has its Korean words', () => {
  const said = [bash('ls'), bash('rm a'), bash('curl a'), bash('a > b'), bash('a > b; c > d'), askInWords('Write', { path: 'a' }), askInWords('Edit', { path: 'a' }), askInWords('PtyShellSend', {}), askInWords('design_change', { drawing: 'a' }),
    ...['*** Add File: a', '*** Update File: a\n*** Update File: b', '*** Delete File: a'].map((patch) => askInWords('apply_patch', { patch }))];
  for (const one of said) expect(ROOMS_BOTS_KO[one!.words]).toBeTruthy();
});

test('a sign inside quotes is no file, and a delete is one that is asked about each time', () => {
  for (const command of [`awk '$1 > II' list.txt`, `grep "a->II" notes`, `python3 -c 'print(2 > 1)'`, "cat <<'EOF'\nx > II\nEOF"]) {
    expect(askInWords('Bash', { command })).toEqual({ words: 'It runs a command on this computer.' });
  }
  expect(askInWords('Bash', { command: `printf 'a > b' > "out file.txt"` })).toMatchObject({ vars: { file: 'out file.txt' } });
  expect([canLose('Bash', { command: 'rm old.txt' }), canLose('Bash', { command: 'ls' })]).toEqual([true, false]);
});

test('the mark, not the wording, says what can be lost: every delete and every overwrite is asked about each time', () => {
  const lost: [string, unknown][] = [
    ...['rm old.txt', 'rm "a b.txt"', 'rm a.txt b.txt', 'rm *.txt', 'rm -rf build/', 'rmdir build', 'mv new.txt old.txt', 'mv -f a b'].map((command): [string, unknown] => ['Bash', { command }]),
    ['exec_command', { cmd: ['/bin/bash', '-lc', 'rm old.txt'] }], ['RunShell', { command: ['rm', 'a b'] }],
    ['Edit', { path: 'a' }], ['Write', { file_path: 'a' }], ['apply_patch', { patch: '*** Update File: a' }], ['Bash', { command: 'echo x > a.txt' }],
    ['apply_patch', { patch: '*** Delete File: a' }], ['apply_patch', { patch: '*** Update File: a\n*** Delete File: b' }],
  ];
  for (const [tool, args] of lost) expect([args, canLose(tool, args)]).toEqual([args, true]);
  const kept: [string, unknown][] = [['Bash', { command: 'ls' }], ['Bash', { command: 'mkdir a' }], ['apply_patch', { patch: '*** Add File: a' }]];
  for (const [tool, args] of kept) expect([args, canLose(tool, args)]).toEqual([args, false]);
  // No sentence that speaks of deleting stands without the mark.
  for (const [tool, args] of [...lost, ...kept]) { const said = askInWords(tool, args)!; if (/delet/iu.test(said.words)) expect([said.words, said.loses]).toEqual([said.words, true]); }
});
