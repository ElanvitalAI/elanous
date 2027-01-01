/** `eln desktop update [--on <computer>] [--now] [--json]` (UPDATE-WITHOUT-ASKING): asks the running Elanous app what waits and why, and with
 *  --now lets it go on. The app answers on 127.0.0.1 with the key of its own discovery file (owner only). Nothing is fetched or installed here. */
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse } from 'node:path';
import browserPolicy from '../../graphs/policies/desktop-browser-policy.js';
import updatePolicy from '../../graphs/policies/desktop-update-without-asking.yaml';
import { desktopBrowserDiscoveryDir, isDesktopBridgePidAlive, resolveDesktopBrowserHome } from '../tool-runtime/desktop-browser-runtimes.js';
import { isComputerName, overSsh } from './over-ssh.js';

export interface UpdateReport {
  readonly app: string; readonly service: string | null; readonly choice: 'ask' | 'now'; readonly updating: boolean;
  readonly waiting: { readonly what: 'service' | 'app' | 'restart'; readonly version: string } | null;
  readonly why: string | null; readonly started: boolean;
}
/** null = no running app answers · 'old' = it runs, but does not know this question. */
export type UpdateDoorClient = (now: boolean) => Promise<UpdateReport | 'old' | null>;
export type RemoteUpdate = (computer: string, line: string) => Promise<{ code: number; stdout: string; stderr: string }>;

const LIMIT_MS = 40_000; // not-policy: a login shell plus two looks at the running programs over a slow line
const isReport = (value: unknown): value is UpdateReport => !!value && typeof value === 'object' && typeof (value as UpdateReport).app === 'string' && typeof (value as UpdateReport).started === 'boolean';

export async function askUpdateDoor(now: boolean, deps: { dir?: string; fetch?: typeof fetch; alive?: (pid: number) => boolean } = {}): Promise<UpdateReport | 'old' | null> {
  const dir = deps.dir ?? desktopBrowserDiscoveryDir(resolveDesktopBrowserHome(process.platform, process.env, homedir));
  const file = parse((browserPolicy as { agent: { bridge_file: string } }).agent.bridge_file);
  let names: string[];
  try { names = readdirSync(dir).filter(name => name.startsWith(`${file.name}-`) && name.endsWith(file.ext)); } catch { return null; }
  let old = false;
  for (const name of names) {
    try {
      const door = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { port?: unknown; token?: unknown; pid?: unknown };
      if (!Number.isInteger(door.port) || typeof door.token !== 'string' || !(deps.alive ?? isDesktopBridgePidAlive)(Number(door.pid))) continue;
      const answer = await (deps.fetch ?? fetch)(`http://127.0.0.1:${door.port as number}/v1/browser/update`, {
        method: 'POST', headers: { authorization: `Bearer ${door.token}`, 'content-type': 'application/json' }, body: JSON.stringify(now ? { now: true } : {}),
        signal: AbortSignal.timeout(updatePolicy.service_wait_ms * 3 + updatePolicy.work.sample_ms), redirect: 'error',
      });
      if (answer.status === 404) { old = true; continue; }
      const body: unknown = await answer.json();
      if (answer.ok && isReport(body)) return body;
    } catch { /* another app's file, or one that just closed */ }
  }
  return old ? 'old' : null;
}

const WORDS = {
  en: {
    name: '--on takes the name of a computer from your ssh settings.',
    closed: 'Elanous is not open there, or it is too old to answer. On that computer, open Elanous and choose Elanous › Check for Updates… in the menu bar.',
    here: 'Elanous is not open on this computer, or it is too old to answer. Open Elanous and choose Elanous › Check for Updates… in the menu bar.',
    versions: (app: string, service: string | null) => `App ${app} · background service ${service ?? 'did not answer'}`,
    none: 'No update is waiting.', updating: 'The update is running now.',
    waiting: { service: (v: string) => `Waiting: the background service has to start again as ${v}.`, app: (v: string) => `Waiting: Elanous ${v} is downloaded and checked, and has to be installed.`, restart: (v: string) => `Waiting: Elanous ${v} is in place, and the app has to start again.` },
    why: { terminal: 'A program is running in a terminal.', program: 'A program that Elanous started is working.', answer: 'A chat answer is being written.', unsaved: 'An edit in the app is not saved yet. It has to be saved first.', unknown: 'It could not be measured whether something is running.', 'in-use': 'Somebody used the computer a moment ago.' } as Record<string, string>,
    alone: 'Nobody is there and nothing is running: it goes on by itself.', chosen: 'The app is set to update right away: it goes on at the next quiet moment.',
    how: 'To finish it now: eln desktop update --now', started: 'Started. Open terminals come back in the same places.',
  },
  ko: {
    name: '--on 에는 ssh 설정에 있는 컴퓨터 이름을 적습니다.',
    closed: '그 컴퓨터에서 Elanous 가 열려 있지 않거나, 이 질문에 답하지 못하는 예전 판입니다. 그 컴퓨터에서 Elanous 를 열고 메뉴 막대의 Elanous › 업데이트 확인… 을 누르세요.',
    here: '이 컴퓨터에서 Elanous 가 열려 있지 않거나, 이 질문에 답하지 못하는 예전 판입니다. Elanous 를 열고 메뉴 막대의 Elanous › 업데이트 확인… 을 누르세요.',
    versions: (app: string, service: string | null) => `앱 ${app} · 백그라운드 서비스 ${service ?? '답 없음'}`,
    none: '기다리는 업데이트가 없습니다.', updating: '지금 업데이트하고 있습니다.',
    waiting: { service: (v: string) => `기다리는 것: 백그라운드 서비스를 ${v} 판으로 다시 켜야 합니다.`, app: (v: string) => `기다리는 것: 내려받아 서명을 확인한 Elanous ${v} 을 설치해야 합니다.`, restart: (v: string) => `기다리는 것: Elanous ${v} 이 이미 놓여 있고, 앱을 다시 켜야 합니다.` },
    why: { terminal: '터미널에서 프로그램이 돌고 있습니다.', program: 'Elanous 가 띄운 프로그램이 일하고 있습니다.', answer: '채팅 답변을 쓰는 중입니다.', unsaved: '앱에 아직 저장하지 않은 편집이 있습니다. 먼저 저장해야 합니다.', unknown: '돌고 있는 일이 있는지 재지 못했습니다.', 'in-use': '조금 전까지 누군가 컴퓨터를 쓰고 있었습니다.' } as Record<string, string>,
    alone: '아무도 없고 돌고 있는 일도 없어서 저절로 이어집니다.', chosen: '바로 하기로 되어 있어서 다음 조용한 순간에 이어집니다.',
    how: '지금 마치려면: eln desktop update --now', started: '시작했습니다. 열린 터미널은 같은 자리에 다시 열립니다.',
  },
};

/** 0 = reported or started · 1 = no answer, or --now could not start. */
export async function runUpdateRoad(options: { on?: string; now?: boolean; json?: boolean }, deps: {
  platform?: NodeJS.Platform; locale?: string; door?: UpdateDoorClient; remote?: RemoteUpdate; write?: (line: string) => void;
} = {}): Promise<number> {
  const t = WORDS[(deps.locale ?? Intl.DateTimeFormat().resolvedOptions().locale).toLowerCase().startsWith('ko') ? 'ko' : 'en'];
  const write = deps.write ?? ((line: string) => { process.stdout.write(`${line}\n`); });
  const fail = (error: string) => { write(options.json ? JSON.stringify({ ok: false, error }) : error); return 1; };
  let report: UpdateReport | 'old' | null = null;
  if (options.on !== undefined) {
    if (!isComputerName(options.on)) return fail(t.name);
    const line = `eln desktop update --json${options.now ? ' --now' : ''}`;
    const there = await (deps.remote ?? ((computer, command) => overSsh(computer, command, { keep: true, limitMs: LIMIT_MS })))(options.on, line);
    for (const said of there.stdout.split('\n')) try { const value: unknown = JSON.parse(said); if (isReport(value)) report = value; } catch { /* a greeting of the login shell */ }
    if (!report) return fail(`${options.on}: ${there.code === 255 ? there.stderr.trim().split('\n').at(-1)?.slice(0, 300) || t.closed : t.closed}`);
  } else report = await (deps.door ?? askUpdateDoor)(options.now === true);
  if (!report || report === 'old') return fail(t.here);
  const missed = options.now === true && !report.started && !!report.waiting;
  if (options.json) { write(JSON.stringify({ ok: !missed, ...report })); return missed ? 1 : 0; }
  write(t.versions(report.app, report.service));
  if (report.updating) { write(t.updating); return 0; }
  if (!report.waiting) { write(t.none); return 0; }
  write(t.waiting[report.waiting.what](report.waiting.version));
  if (report.started) { write(t.started); return 0; }
  write(report.why ? t.why[report.why] ?? t.why.unknown! : report.choice === 'now' ? t.chosen : t.alone);
  if (!options.now) write(t.how);
  return missed ? 1 : 0;
}
