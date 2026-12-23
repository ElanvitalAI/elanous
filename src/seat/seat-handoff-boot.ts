import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seatHandoffStateRoot } from '../seat-memory/memory-files.js';
import { buildOpHandoffRecall } from '../seat-memory/seat-handoff-recall.js';
import { isOpFaceSeat } from './director-seat.js';
import { seatStateRoot } from './seat-identity.js';

/** The OP first-turn handoff shares the seat boot's home and isolated state root. */
export function readSeatHandoffBootPrompt(seat: string, home: string, now: Date, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isOpFaceSeat(seat)) return null;
  const stateRoot = seatHandoffStateRoot(home, env);
  const trustedBase = stateRoot === join(home, 'elanous-hq', 'seat-state') ? home : dirname(stateRoot);
  return buildOpHandoffRecall(stateRoot, now, trustedBase);
}

const OP_ROLE_PACK_PATH = join(import.meta.dir, '..', '..', 'seats', 'OP-ELN', 'ROLE-PACK.md');
const rolePackByteLimit = 32 * 1024;
const opsRulesByteLimit = 512 * 1024;
const opsRulesSectionCharLimit = 16 * 1024;

/** Test seams: another pack/rules path, and the reader (so a read failure can be injected and every boot read observed). */
export interface OpBootRulesDeps {
  rolePackPath?: string;
  opsRulesPath?: string;
  readText?: (path: string) => string;
}

const readUtf8 = (path: string): string => readFileSync(path, 'utf8');

/** Packaged OP instructions reach the same first-turn system message as the seat boot card. */
export function readOpRolePackBootPrompt(seat: string, deps: OpBootRulesDeps = {}): string | null {
  if (!isOpFaceSeat(seat)) return null;
  const path = deps.rolePackPath ?? OP_ROLE_PACK_PATH;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > rolePackByteLimit) return '⚠ OP-ELN ROLE-PACK 확인 실패: 팩 형식 또는 크기 오류. 권한 효과를 실행하지 말고 OP에 보고하라.';
    const body = (deps.readText ?? readUtf8)(path).trim();
    if (!body.startsWith('# OP-ELN ROLE-PACK')) return '⚠ OP-ELN ROLE-PACK 확인 실패: 팩 머리말 오류. 권한 효과를 실행하지 말고 OP에 보고하라.';
    return body;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return `⚠ OP-ELN ROLE-PACK 확인 실패: ${code === 'ENOENT' ? '설치본에 팩 없음' : '읽기 오류'}. 권한 효과를 실행하지 말고 OP에 보고하라.`;
  }
}

// The heading itself, with at most one suffix in parentheses: «OP 지휘자 규칙과 무관한 기록» is another section.
const OPS_RULES_SECTION = /^(#{1,6})\s+OP 지휘자 규칙(?:\s*\([^()\n]*\))?\s*$/u;

/** The «OP 지휘자 규칙» section of the host's OPS-RULES.md (heading to the next heading of the same or a higher level). */
export function readOpOpsRulesBootPrompt(seat: string, home: string, deps: OpBootRulesDeps = {}): string | null {
  if (!isOpFaceSeat(seat)) return null;
  const path = deps.opsRulesPath ?? join(seatStateRoot(home), 'OPS', 'OPS-RULES.md');
  const fail = (why: string): string => `⚠ OPS-RULES «OP 지휘자 규칙» 확인 실패: ${why}. 권한 효과를 실행하지 말고 OP에 보고하라.`;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > opsRulesByteLimit) return fail('형식 또는 크기 오류');
    const lines = (deps.readText ?? readUtf8)(path).split(/\r?\n/u);
    const start = lines.findIndex(line => OPS_RULES_SECTION.test(line));
    if (start < 0) return fail('해당 절 없음');
    const level = lines[start]!.match(OPS_RULES_SECTION)![1]!.length;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      const m = lines[i]!.match(/^(#{1,6})\s/u);
      if (m && m[1]!.length <= level) { end = i; break; }
    }
    const section = lines.slice(start, end).join('\n').trim();
    if (section.length <= opsRulesSectionCharLimit) return section;
    // A rule that was cut off is a rule nobody knows is missing: cut at a line and say so.
    return `${section.slice(0, opsRulesSectionCharLimit).replace(/\n[^\n]*$/u, '')}\n⚠ OPS-RULES «OP 지휘자 규칙» 잘림: ${section.length}자 중 앞부분만 실음. 나머지는 ${path} 를 직접 읽어라.`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return fail(code === 'ENOENT' ? '파일 없음' : '읽기 오류');
  }
}
