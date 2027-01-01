'use client';

// SHARED-PICTURE-ASKS — something was shared without a word, so nobody answers. The page asks what to do with it, with three presses.
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import { readShared } from '../../../../../src/share/shared-thing';

const PICTURE = ['Describe it', 'Copy its words', 'Translate it'], OTHER = ['Summarize it', 'Only the key points', 'Translate it'];

export function SharedAsks({ text, onSay }: { text: string; onSay: (line: string) => void }) {
  const t = useWords();
  const shared = readShared(text);
  if (!shared || shared.said) return null;
  const picture = shared.things[0]!.kind === 'picture';
  return <div data-el="shared.asks" className="ml-auto flex max-w-md flex-col items-end gap-2 px-4 pb-2">
    <p className="text-sm font-medium text-foreground">{t(picture ? 'What shall I do with this picture?' : 'What shall I do with this?')}</p>
    <div className="flex flex-wrap justify-end gap-2">
      {(picture ? PICTURE : OTHER).map((line) => <Button key={line} type="button" variant="outline" className="min-h-11 rounded-full md:min-h-8" onClick={() => onSay(t(line))}>{t(line)}</Button>)}
    </div>
  </div>;
}
