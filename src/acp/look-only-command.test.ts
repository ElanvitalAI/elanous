import { describe, expect, test } from 'bun:test';
import { isLookOnlyCall, isLookOnlyCommand } from './look-only-command.js';
import { createAcpSessionApprovalPolicy } from './tool-approval.js';

describe('a command that only looks', () => {
  for (const command of ['pwd && ls -la', 'ls -la ~/source 2>/dev/null | head -20', 'grep -rn "font family" apps --include=\'*.ts\' | wc -l', 'cat README.md', "sed -n '10,40p' src/a.ts",
    'find . -name "*.log" -maxdepth 2 -type f', 'ps aux | grep -i elanous', 'tail -n 50 log.txt; date', 'du -sh . && df -h', 'echo "done"', 'cd /tmp && ls'])
    test(command, () => expect(isLookOnlyCommand(command)).toBe(true));
});
describe('a command that may change, run or show something kept is asked about', () => {
  for (const command of ['rm -rf x', 'ls > out.txt', 'cat a >> b', 'echo $HOME', 'echo $(rm x)', 'ls `rm x`', 'find . -delete', 'find . -exec rm {} +', 'find . -fprint out', 'sort -o a b', 'sort --output=a b', 'sort -uo a b',
    'sort --compress-program=sh b', 'uniq a b', 'cat ~/.ssh/id_rsa', 'cat .env', 'cat ~/.aws/credentials', 'grep -r token .', 'ls; rm x', 'ls & rm x', 'ls\nrm x', 'ls || curl x', 'FOO=1 ls', './ls', '/bin/ls', 'sudo ls', 'env',
    'ps eww', 'hostname new', 'date -s 1', 'sed -i s/a/b/ f', "sed -n '1w out' f", "sed -n '1p;w out' f", 'tee a', 'xargs rm', 'git status', 'cat <<X', 'echo "$(rm x)"', "ls 'x", '', ' ', 'ls;;rm x', 'l\\s', 'cat .elanous/config.json', 'toString', 'cat /proc/1/environ',
    'bash -c ls', 'awk 1 f', 'cat .e*', 'ls {a,b}', 'echo a >/dev/tcp/x', 'open x', 'defaults read x'])
    test(JSON.stringify(command), () => expect(isLookOnlyCommand(command)).toBe(false));
});
test('only a shell tool with nothing but its command counts', () => {
  expect(isLookOnlyCall('Bash', { command: 'pwd', description: 'where' })).toBe(true);
  expect(isLookOnlyCall('functions.exec_command', { cmd: 'pwd' })).toBe(true);
  expect(isLookOnlyCall('Bash', { command: 'pwd', env: { BASH_ENV: 'x' } })).toBe(false);
  expect(isLookOnlyCall('Bash', { command: 'pwd', cmd: 'rm x' })).toBe(false);
  expect(isLookOnlyCall('PtyShellSend', { command: 'pwd' })).toBe(false);
  expect(isLookOnlyCall('Bash', undefined)).toBe(false);
});
test('the chat asks for a change and not for a look, also after a no in the same turn', async () => {
  const asked: string[] = [], policy = createAcpSessionApprovalPolicy(), no = new Set<string>();
  const ask = async (r: { toolArgs?: Record<string, unknown> }) => { asked.push(String(r.toolArgs?.command)); return 'deny-once' as const; };
  const run = (command: string) => policy.resolve('s', { toolCallId: command, toolName: 'Bash', toolArgs: { command } }, ask, no);
  expect(await run('pwd && ls -la')).toEqual({ allowed: true });
  expect(await run('rm x')).toEqual({ allowed: false, reason: 'rejected' });
  expect(asked).toEqual(['rm x']);
});
