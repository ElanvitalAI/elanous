import { useWords } from '@/lib/screen-words';

/** One whole sentence with a command in it: «{code}» marks its place, so each language puts it where it belongs. Never build a sentence from pieces. */
export function SentenceWithCode({ text, code, codeClassName = 'rounded bg-muted px-1' }: { text: string; code: string; codeClassName?: string }) {
  const [before, after = ''] = useWords()(text).split('{code}');
  return <>{before}<code className={codeClassName}>{code}</code>{after}</>;
}
