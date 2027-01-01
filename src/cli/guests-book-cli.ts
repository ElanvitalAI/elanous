import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';

const TOLD = '손님에게 저녁이 끝나면 말과 그림을 지운다고 알렸다면 책은 그 약속과 다릅니다. 책에 남는다고 알린 저녁에만 --guests-told 를 붙여 주세요.';
export function registerGuestsBookCommand(program: Command, root: () => string = effectiveInstanceRoot, output: (line: string) => void = console.log): void {
  const guests = program.commands.find((c) => c.name() === 'guests') ?? program.command('guests');
  guests.command('book').description('Make a digital book (one PDF on this computer) of the evening: lines, drawings, toasts, greetings. Make it before the words of the guests are erased').argument('<file.pdf>')
    .option('--guests-told', 'the guests were told that their lines and drawings stay in a book').option('--title <words>', 'the words on the cover; the occasion of the evening when left out').option('--from <HH:MM>', 'leave out what was said before this time')
    .action(async (file: string, o: { guestsTold?: boolean; title?: string; from?: string }) => {
      try {
        if (!o.guestsTold) throw new Error(TOLD);
        const { writeKeepsake } = await import('../exec-requests/keepsake.js'); // it brings the browser that writes the PDF: only for this command
        const made = await writeKeepsake(root(), file, o), { lines, pictures, toasts, greetings } = made.book;
        output(`${made.file}\n방명록 ${lines.length}줄 · 그림 ${pictures.length}장 · 건배사 ${toasts.length}개 · 인사말 ${greetings.length}개. 이 컴퓨터에만 있습니다. 한 번 넘겨 본 다음에 손님의 말과 그림을 지우세요. 내린 것은 들어 있지 않습니다.`);
      } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
    });
}
