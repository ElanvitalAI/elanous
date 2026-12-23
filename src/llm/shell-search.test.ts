import { expect, test } from 'bun:test';
import { shellOnlySearches } from './shell-search.js';

test('a shell step that only lists or searches is search; anything that reads, changes, tests or commits is work', () => {
  for (const command of ['rg --files src', 'cd src && find . -name "*.ts" | head -5', 'ls -la; grep -rn foo src 2>/dev/null', 'LC_ALL=C /usr/bin/grep foo src',
    ['bash', '-lc', 'rg foo'], ['rg', 'foo', 'src']]) expect([command, shellOnlySearches(command)]).toEqual([command, true]);
  for (const command of ['cat src/llm.ts', "sed -n '1,40p' src/llm.ts", 'cd src && bun test ./llm.test.ts', 'git status', 'rg -l foo | xargs sed -i s/a/b/',
    'find . -name x -delete', 'echo done > out.txt', 'grep $(cat names) src', ['bash', '-lc', 'git push'], '', undefined, 7]) {
    expect([command, shellOnlySearches(command)]).toEqual([command, false]);
  }
});
