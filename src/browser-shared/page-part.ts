/** Which part of a long page this is, in numbers, and the call that reads on. The same words wherever a page is cut. */
const number = (value: number) => value.toLocaleString('en-US');

/** The last line of a page reading that is not the whole page. */
export function linesPart(from: number, count: number, total: number): string {
  const to = from - 1 + count;
  return `… Lines ${number(from)}–${number(to)} of ${number(total)}. ${to < total ? `Read on: desktop_browser_snapshot with from: ${to + 1}, or one part of the page by its region ref. Do not answer for lines you have not read.` : 'This is the end.'}`;
}

/** Our own last line of a part, not a line of the page. */
export const PART_LINE = /^… Lines [\d,]+–[\d,]+ of [\d,]+\./u;

/** For the texts that `read` took out of a page: undefined when all of them are whole. */
export function partOf(cut: readonly { name: string; from: number; to: number; total: number }[]): string | undefined {
  if (!cut.length) return undefined;
  return `${cut.map(one => `${one.name}: characters ${number(one.from)}–${number(one.to)} of ${number(one.total)}, read on with from: ${one.to}`).join('; ')}. One selector at a time: step read with that selector and from. Do not answer for what you have not read.`;
}
