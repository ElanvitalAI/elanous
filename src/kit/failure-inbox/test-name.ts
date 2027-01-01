// A-TEST-NAME-IN-BACKTICKS. S: a worker reports a red test of main as `file > suite > case`. C: some wrote it as markdown, with the remark behind it
// (file` > `case` — also red on main), and no reader knew the test any more: 26 records of 12-29 could not end while their test was green.
// Q: which test does such a line name? A: the words between the marks. Everything else stays as it was written.
const FILE = String.raw`\S*/\S+\.test\.[cm]?[jt]sx?`; // a marked name without its folder names no file of main: it stays unread
/** `file > suite > case` without the marks and the remark a worker put around it. */
export function plainTest(ref: string): string {
  const [, file, name] = new RegExp(`^\`?(${FILE})(?::\\d+)?\` > (.+)$`, 'su').exec(ref) ?? [];
  if (file) return `${file} > ${/^`([^`]+)`/u.exec(name!)?.[1] ?? name!.replace(/^`(?=[^`]*$)/u, '')}`;
  const [, open] = new RegExp(`^(${FILE} > [^\`]+)\`(?: — .*)?$`, 'su').exec(ref) ?? [];
  return open ?? ref;
}
