// Read-only checks for the guest-day settings and the installed guest wishes.
// The door, live devices, AI, network and computer still need independent checks.
import { canDoFile, guestsNow, offeredKorean } from './can-do.js';
import { guestOffers } from '../exec-requests/guest-graphs.js';
import { readHouseFacts, type HouseFacts } from '../exec-requests/house-facts.js';
import { installedGraphs, occasionNow, type InstalledGraph } from '../exec-requests/planner.js';

export interface ReadyLine { readonly id: string; readonly ok: boolean; readonly text: string }

/** These are the five home graphs offered for guest requests. */
export const GUEST_WISHES = ['short-text', 'guest-drawing', 'guest-book', 'guest-translation', 'guest-toast', 'guest-words'] as const;

type Installed = () => Promise<readonly Pick<InstalledGraph, 'id' | 'title' | 'path'>[]>;
export async function checkGuestSettings(root: string, graphs: Installed = installedGraphs): Promise<ReadyLine[]> {
  const now = guestsNow(root), guest = now === 'here';
  const lines: ReadyLine[] = [{ id: 'guest-mode', ok: guest, text: guest ? '손님 모드: 켜짐' : now === 'unknown' ? '손님 모드: 설정 파일을 읽지 못함. 고칠 때까지 손님이 있는 날로 다룸. 고칠 것: eln guests on --occasion "<행사 이름>" 으로 파일을 새로 쓰세요.' : `손님 모드: 켜짐이 필요하지만 꺼져 있음. 고칠 것: ${canDoFile(root)}에서 손님 모드를 켜세요.` }];
  let installed: Set<string> | undefined, there: Awaited<ReturnType<Installed>> = [];
  try { there = await graphs(); installed = new Set(there.map((graph) => graph.id)); } catch { /* Each wish remains unknown, never green. */ }
  for (const id of GUEST_WISHES) {
    const ok = installed?.has(id) === true;
    lines.push({ id, ok, text: ok ? `${id}: 설치됨` : `${id}: 설치가 필요하지만 ${installed ? '찾을 수 없음' : '설치 목록을 읽지 못함'}. 고칠 것: ${id} 그래프 설치를 확인하세요.` });
  }
  // What a guest's sentence can start. Nothing, or something that is never started for a guest, would look like a fault on the evening.
  const offers = (await guestOffers(root, async () => there as readonly InstalledGraph[])).filter((graph) => graph.on), good = offers.filter((graph) => graph.fits).map((graph) => graph.title);
  lines.push({ id: 'offer', ok: good.length > 0 || now === 'none', text: good.length ? `손님이 말로 할 수 있는 일: ${good.join(', ')}` : now === 'none' ? '손님이 말로 할 수 있는 일: 손님 모드를 켤 때 정해짐' : '손님이 말로 할 수 있는 일: 하나도 없음. 고칠 것: 설정의 «손님이 와요»에서 고르세요.' });
  for (const graph of offers) if (!graph.fits && !lines.some((said) => said.id === graph.id && !said.ok)) lines.push({ id: `offer:${graph.id}`, ok: false, text: `${graph.title}: 목록에 있지만 손님은 시작할 수 없음. 고칠 것: 설정의 «손님이 와요»에서 빼세요.` });
  const occasion = occasionNow(root);
  lines.push({ id: 'occasion', ok: true, text: occasion ? `손님이 되물어 들을 수 있는 글: «${occasion.replace(/\s+/gu, ' ')}»` : '손님이 되물어 들을 수 있는 글: 없음' });
  let told: HouseFacts | undefined; try { told = readHouseFacts(root); } catch { /* said below */ }
  const left = told ? [...told.secret, ...told.unread].sort((a, b) => a - b) : [];
  lines.push({ id: 'facts', ok: !!told && !left.length, text: !told ? '바로 답하는 물음: 파일을 읽지 못함. 고칠 것: eln guests facts 로 보세요.' : left.length ? `바로 답하는 물음: ${left.join(', ')}번째 줄은 쓸 수 없음. 고칠 것: eln guests facts 로 보세요.` : told.facts.length ? `바로 답하는 물음: ${told.facts.map((fact) => fact.keys[0]).join(', ')}` : '바로 답하는 물음: 없음 (화장실, 주차처럼 자주 묻는 것은 eln guests facts)' });
  const wishes: Record<string, string> = { '커피': 'coffee', '가게 한 줄': 'short-text', '짧은 글': 'short-text', '인사말': 'guest-words', '그림': 'guest-drawing', '방명록': 'guest-book' };
  for (const name of offeredKorean(root) ?? []) {
    const graph = wishes[name], ok = !!graph && installed?.has(graph) === true;
    lines.push({ id: `wish:${name}`, ok, text: graph ? `${name}: ${graph} ${ok ? '설치됨' : '설치 확인 필요'}` : `${name}: 확인할 줄 모르는 부탁` });
  }
  return lines;
}

import { statfsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { whoAnswersGuests, type WhoAnswers } from '../exec-requests/ask-model.js';

const AI_WAIT_MS = 15_000; // not-policy: a guest should not wait longer than fifteen seconds for a tiny question
const IO_WAIT_MS = 3_000; // not-policy: local observations should not hold up the other lines
const ROOM_WAIT_MS = 12_000; // not-policy: the program of the AI company has to start before it can tell
const DISK_MIN = 1024 ** 3; // not-policy: reserve one GiB for an evening's work
const run = promisify(execFile);
import { roomLeft, roomLine, type AskRoom } from './brain-room.js';
import { createDeviceList } from './device-list.js';
import { conditionText, type DeviceCondition } from './condition.js';
export interface DeviceObservation { readonly id: string; readonly name: string; readonly connected: boolean | null; readonly heardAgoMs?: number | null; readonly condition?: DeviceCondition }
export interface ReadyDeps {
  readonly root: string;
  readonly graphs?: Installed;
  readonly door: () => Promise<{ readonly open: boolean; readonly devices: readonly DeviceObservation[] }>;
  readonly ai?: () => Promise<string | WhoAnswers>;
  /** How much of a brain's subscription is left. */ readonly room?: AskRoom;
  readonly internet?: () => Promise<boolean>;
  readonly power?: () => Promise<{ readonly ac: boolean; readonly awake: boolean }>;
  readonly disk?: () => Promise<number>;
  readonly now?: () => number;
  readonly timeout?: <T>(work: Promise<T>, ms: number) => Promise<T>;
}

async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); })]); } // wait-reason: an external service must not hold up the check
  finally { if (timer) clearTimeout(timer); }
}
async function computerPower(): Promise<{ ac: boolean; awake: boolean }> {
  if (process.platform !== 'darwin') throw new Error('unsupported');
  const [battery, settings] = await Promise.all([run('pmset', ['-g', 'batt'], { timeout: IO_WAIT_MS }), run('pmset', ['-g', 'custom'], { timeout: IO_WAIT_MS })]);
  const ac = /AC Power/u.test(battery.stdout);
  const acSettings = /AC Power:[\s\S]*?(?=Battery Power:|UPS Power:|$)/u.exec(settings.stdout)?.[0];
  const awake = !!acSettings && /^\s*sleep\s+0\s*$/mu.test(acSettings);
  return { ac, awake };
}
async function network(): Promise<boolean> {
  const sites = ['https://elanous.ai', 'https://registry.npmjs.org'];
  return Promise.any(sites.map((site) => fetch(site, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(IO_WAIT_MS) }))).then(() => true, () => false);
}
/** Each observation is isolated; errors are unknown, never a green guess. */
export async function checkReady(o: ReadyDeps): Promise<{ readonly lines: readonly ReadyLine[]; readonly exitCode: number }> {
  const timeout = o.timeout ?? bounded, now = o.now ?? Date.now;
  const safe = async <T>(f: () => Promise<T>, ms = IO_WAIT_MS): Promise<T | undefined> => { try { return await timeout(Promise.resolve().then(f), ms); } catch { return undefined; } };
  const started = now(); let brain = '', behind = '', behindSaid = false;
  const [door, settings, aiResult, internet, power, disk] = await Promise.all([
    safe(o.door), safe(() => checkGuestSettings(o.root, o.graphs)), (async () => { const answer = await safe(async () => { const said = await (o.ai ?? whoAnswersGuests)(); if (typeof said === 'string') return said; brain = said.brain; behind = said.behind; behindSaid = !!said.behindAnswer.trim(); return said.answer; }, AI_WAIT_MS); return { answer, elapsed: Math.max(0, now() - started) / 1000 }; })(),
    safe(o.internet ?? network), safe(o.power ?? computerPower), safe(o.disk ?? (async () => { const s = statfsSync(o.root); return s.bavail * s.bsize; })),
  ]);
  const { answer, elapsed } = aiResult;
  const line = (id: string, ok: boolean, good: string, bad: string): ReadyLine => ({ id, ok, text: ok ? `${id}: ${good}` : `${id}: ${bad}` });
  const lines: ReadyLine[] = [line('door', door?.open === true, '이 네트워크에서 열림', door ? '열린 문을 확인하지 못함. 고칠 것: 문을 확인하세요.' : 'Elanous가 대답하지 않음. Elanous를 시작하세요.')];
  const devices = door?.devices ?? createDeviceList(o.root).list().map((d) => ({ id: d.id, name: d.name, connected: null }));
  if (!devices.length) lines.push({ id: 'devices', ok: false, text: door ? '가입한 기기가 없음' : 'Elanous가 대답하지 않음. Elanous를 시작하세요.' });
  for (const d of devices) {
    const quiet = d.connected === true && 'heardAgoMs' in d && (d.heardAgoMs == null || d.heardAgoMs > 45_000);
    const ok = d.connected === true && !quiet;
    const state = !door ? 'Elanous가 대답하지 않음. Elanous를 시작하세요.' : quiet ? '대답이 없음' : d.connected === false ? '연결되지 않음' : d.connected === null ? '현재 연결 여부를 확인하지 못함' : '연결됨';
    lines.push({ id: `device:${d.id}`, ok, text: `${d.name}: ${state}${!ok && door ? ` (목록: ${join(o.root, 'devices.json')}). 고칠 것: 기기를 확인하세요.` : ''}${conditionText('condition' in d ? d.condition : undefined)}` });
  }
  lines.push(...(settings ?? [{ id: 'guest-settings', ok: false, text: '손님 설정: 읽혀야 하지만 확인하지 못함. 고칠 것: 손님 설정과 그래프를 확인하세요.' }]));
  lines.push(line('ai', typeof answer === 'string' && !!answer.trim(), `손님 말에 응답함 (${brain ? `${brain}, ` : ''}${elapsed.toFixed(1)}초)`, `작은 질문에 답해야 하지만 ${brain ? `${brain} 의 ` : ''}답이 없음 (${elapsed.toFixed(1)}초). 고칠 것: 이 컴퓨터의 AI 로그인을 확인하세요. 스스로 손을 가진 프로그램(agy, Claude Code)만 있으면 손님에게는 쓰지 않습니다.`));
  if (brain) {
    lines.push({ id: 'second-brain', ok: behindSaid, text: behindSaid ? `늦으면 ${behind} 이(가) 이어받음 (물어보니 답함)` : behind ? `이어받을 ${behind} 에 로그인은 되어 있지만 물어보니 답이 없음. 고칠 것: 그 로그인이 막혔거나 다 쓴 것인지 보세요.` : 'AI 가 늦을 때 이어받을 다른 회사의 AI 로그인이 없음. 고칠 것: 둘째 AI 에 로그인하세요.' });
    lines.push(...await Promise.all([brain, behind].filter(Boolean).map(async (name) => { const got = await safe(async () => ({ room: await (o.room ?? roomLeft)(name) }), ROOM_WAIT_MS); return roomLine(name, got ? got.room : null); })));
  }
  lines.push(line('internet', internet === true, '연결됨', '연결되어야 하지만 응답이 없음. 고칠 것: 인터넷 연결을 확인하세요.'));
  lines.push(line('power', power?.ac === true, '전원 연결됨', 'AC 전원이 필요하지만 없거나 확인하지 못함. 고칠 것: 전원 어댑터를 연결하세요.'));
  lines.push(line('sleep', power?.awake === true, '잠자기 꺼짐', '잠자기가 꺼져야 하지만 켜져 있거나 확인하지 못함. 고칠 것: 시스템 설정에서 전원 연결 시 잠자기를 끄세요.'));
  lines.push(line('disk', typeof disk === 'number' && disk >= DISK_MIN, `여유 공간 ${(disk! / 1024 ** 3).toFixed(1)} GiB`, '1 GiB 여유가 필요하지만 부족하거나 확인하지 못함. 고칠 것: 저장 공간을 확보하세요.'));
  return { lines, exitCode: lines.every((l) => l.ok) ? 0 : 1 };
}
