/** File names and statuses only: callers must not pass source contents here. */
export type VersionFileChange = Readonly<{ path: string; kind: 'added' | 'changed' | 'removed' }>;
export type VersionFileCounts = Readonly<{ added: number; changed: number; removed: number }>;

/** Count the final status of each path once. Reject inconsistent input rather than invent a diff. */
export function countVersionFiles(changes: readonly VersionFileChange[]): VersionFileCounts {
  const seen = new Set<string>();
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const change of changes) {
    if (!change.path || seen.has(change.path) || !Object.hasOwn(counts, change.kind)) {
      throw new Error('invalid version file changes');
    }
    seen.add(change.path);
    counts[change.kind]++;
  }
  return counts;
}

export interface VersionNote {
  readonly sentence: string;
  readonly files: readonly VersionFileChange[];
  readonly counts: VersionFileCounts;
}

/** Only accept a request/commit subject and file metadata, never file contents. */
export function makeVersionNote(sentence: string, files: readonly VersionFileChange[]): VersionNote {
  if (typeof sentence !== 'string' || !Array.isArray(files) || files.length > 200) throw new Error('invalid version note');
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || file.path.length > 200 || /[\r\n\x00-\x1f\x7f]/.test(file.path) || file.path.startsWith('/') || file.path.split('/').includes('..')) throw new Error('invalid version note');
  }
  const counts = countVersionFiles(files);
  const first = sentence.split(/[\r\n]/, 1)[0]!.trim();
  if (!first) throw new Error('invalid version note');
  // Conceal input that appears to contain credentials, contact details or URLs.
  const sensitive = /(?:password|passwd|secret|token|api.?key|비밀번호|암호|[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/)/i;
  return { sentence: sensitive.test(first) ? '상세 내용 숨김' : first.slice(0, 120), files: files.map(({ path, kind }) => ({ path, kind })), counts };
}

/** Compare content digests, without retaining file contents in the version note. */
export function diffVersionFiles(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): VersionFileChange[] {
  const result: VersionFileChange[] = [];
  for (const path of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, path)) result.push({ path, kind: 'removed' });
    else if (before[path] !== after[path]) result.push({ path, kind: 'changed' });
  }
  for (const path of Object.keys(after).sort()) {
    if (!Object.hasOwn(before, path)) result.push({ path, kind: 'added' });
  }
  return result;
}
