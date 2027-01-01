import type { Command } from 'commander';
import { houseFactsFile, readHouseFacts } from '../exec-requests/house-facts.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';

export function registerGuestsFactsCommand(program: Command, root: () => string = effectiveInstanceRoot, output: (line: string) => void = console.log): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('facts').description('Show what a guest is told at once: the toilet, parking, the end of the evening').action(() => {
    const { facts, secret, unread } = readHouseFacts(root());
    output(`${houseFactsFile(root())}\n한 줄에 하나씩: 화장실, toilet | 복도 끝 왼쪽이에요.`);
    for (const fact of facts) output(`🟢 ${fact.keys.join(', ')} → ${fact.answer}`);
    for (const n of secret) output(`고칠 것: ${n}번째 줄은 비밀번호나 전화번호가 있는 것 같아 쓰지 않습니다.`);
    for (const n of unread) output(`고칠 것: ${n}번째 줄은 «묻는 말 | 답» 꼴이 아니거나, 빈칸이 남았거나, 답이 너무 깁니다.`);
    if (!facts.length) output('아직 답이 하나도 없습니다.');
    if (secret.length || unread.length) process.exitCode = 1;
  });
}
