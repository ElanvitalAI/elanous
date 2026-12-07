import { closeSync, fsyncSync, openSync, renameSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { getAppliedGlobalTestRoot } from '../cli/test-flag.js';

export function memoryRoot(): string {
  // --test-state-dir is inherited by child TUI/daemon processes through
  // ELANOUS_STATE_DIR; the in-process flag marker is not inherited.
  // MEMORY-STORE-ONE-PER-SCOPE (E-1 · §6a⑤): unstamped shell and stamped seat
  // session (ELANOUS_STATE_DIR = elanousStateRoot()) share ONE canonical user store.
  const base = getAppliedGlobalTestRoot() ?? elanousStateRoot();
  return join(base, 'elanous', 'memory');
}

/** OP handoff reads share the test-state boundary with file memory. */
export function seatHandoffStateRoot(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const isolated = getAppliedGlobalTestRoot() ?? env.ELANOUS_STATE_DIR?.trim();
  return isolated ? join(isolated, 'seat-state') : join(home, 'elanous-hq', 'seat-state');
}

/**
 * 임시 파일 → fsync → rename → 폴더 fsync. rename 만으로는 «원자적»이지만 «내구적»이 아니다.
 * 🩸 09-25 GCP debian-12(ext4): `memory add` 직후 전원 차단 재부팅 → 새 기억 파일과 MEMORY.md 가 크기만 남고
 * 내용이 전부 NUL 이 됐다(같은 순간의 sqlite 넷은 무결 — sqlite 는 스스로 fsync 한다).
 */
export function writeFileDurable(path: string, data: string, fsync: (fd: number) => void = fsyncSync): void {
  const tmp = path + '.tmp';
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, data, null, 'utf-8');
    fsync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  // 이름 바꾸기 자체도 폴더 항목이다 — 폴더를 fsync 해야 재부팅 뒤 새 이름이 남는다(윈도는 폴더를 못 연다 · 그땐 건너뛴다).
  try {
    const dir = openSync(join(path, '..'), 'r');
    try { fsync(dir); } finally { closeSync(dir); }
  } catch { /* 폴더 fsync 를 못 하는 플랫폼 */ }
}

// ── Keyword extraction ───────────────────────────────────────────────

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'for', 'in', 'on', 'at',
  'by', 'with', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'this',
  'that', 'these', 'those', 'it', 'its', 'as', 'from', 'into', 'up', 'down',
  'over', 'under', 'again', 'not', 'no', 'so', 'if', 'can', 'will', 'would',
  'should', 'could', 'may', 'might', 'just', 'only', 'also', 'than', 'then',
]);

/** Cheap keyword extractor: lower, split on non-word, drop stopwords
 *  and 1-char tokens. Works for English + Korean (Korean tokens pass
 *  through since \w matches Unicode word chars in Bun's regex). */
export function extractKeywords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u)) {
    const t = raw.trim();
    if (t.length < 2) continue;
    if (STOPWORDS.has(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}
