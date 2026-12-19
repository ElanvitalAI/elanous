import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seatHandoffStateRoot } from '../seat-memory/memory-files.js';
import { buildOpHandoffRecall } from '../seat-memory/seat-handoff-recall.js';
import { isOpFaceSeat } from './director-seat.js';

/** The OP first-turn handoff shares the seat boot's home and isolated state root. */
export function readSeatHandoffBootPrompt(seat: string, home: string, now: Date, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isOpFaceSeat(seat)) return null;
  const stateRoot = seatHandoffStateRoot(home, env);
  const trustedBase = stateRoot === join(home, 'elanous-hq', 'seat-state') ? home : dirname(stateRoot);
  return buildOpHandoffRecall(stateRoot, now, trustedBase);
}

const OP_ROLE_PACK_PATH = join(import.meta.dir, '..', '..', 'seats', 'OP-ELN', 'ROLE-PACK.md');
const rolePackByteLimit = 32 * 1024;

/** Packaged OP instructions reach the same first-turn system message as the seat boot card. */
export function readOpRolePackBootPrompt(seat: string): string | null {
  if (!isOpFaceSeat(seat)) return null;
  try {
    const info = lstatSync(OP_ROLE_PACK_PATH);
    if (!info.isFile() || info.size > rolePackByteLimit) return '⚠ OP-ELN ROLE-PACK 확인 실패: 팩 형식 또는 크기 오류. 권한 효과를 실행하지 말고 OP에 보고하라.';
    const body = readFileSync(OP_ROLE_PACK_PATH, 'utf8').trim();
    if (!body.startsWith('# OP-ELN ROLE-PACK')) return '⚠ OP-ELN ROLE-PACK 확인 실패: 팩 머리말 오류. 권한 효과를 실행하지 말고 OP에 보고하라.';
    return body;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return `⚠ OP-ELN ROLE-PACK 확인 실패: ${code === 'ENOENT' ? '설치본에 팩 없음' : '읽기 오류'}. 권한 효과를 실행하지 말고 OP에 보고하라.`;
  }
}
