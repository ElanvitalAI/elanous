/**
 * `eln design …` (DESIGN-FREE-CANVAS) — the design board from any conversation. A session at headquarters says `--on <computer>` and the
 * board on that laptop changes while the person looks at it: the same command runs there over the ssh name the person already has.
 */
import { spawn } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Option, type Command } from 'commander';
import { parse } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { DESIGN_LINK_DAYS, DESIGN_LINK_PATH, endDesignLink, listDesignLinks, makeDesignLink } from '../nexus/api/design-link.js';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';
import { registerDesignDocsCommands } from './design-docs-cli.js';
import { inLoginShell, isComputerName, overSsh, shellWord } from './over-ssh.js';
import { checkDrawing, describeCheck, repairs } from '../design/canvas-check.js';
import { describeBoard } from '../design/canvas-ops.js';
import { isFreeFrame } from '../design/free-canvas.js';
import { makeItRealWish } from '../design/canvas-ask.js';
import { DESIGN_IMAGE_MAX_BYTES, type DesignBoard } from '../design/design-model.js';
import { picturePlaces, type Spot } from '../design/picture-places.js';
import { embedSize } from '../design/embeds/embed-ref.js';
import type { DesignSyncAnswer } from '../design/design-sync.js';
import type { DesignTogetherAnswer } from './design-sync-run.js';

const BOARD = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u;
const designLine = (args: readonly string[]): string => `eln design ${args.map(shellWord).join(' ')}`;
/** What runs on the other computer: one line for its login shell, every word quoted. */
export const remoteLine = (args: readonly string[]): string => inLoginShell(designLine(args));

interface BoardFile { readonly name: string; /** data URL of a picture */ readonly data?: string; /** a written document */ readonly text?: string }
const PICTURE_KIND: Readonly<Record<string, string>> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.gif': 'gif', '.heic': 'heic', '.heif': 'heif' };
/** A file the person named, read here: also when the board is on the other computer. */
function boardFile(path: string): BoardFile {
  const kind = PICTURE_KIND[extname(path).toLowerCase()], written = /\.(?:md|markdown)$/iu.test(path);
  if (!kind && !written) throw new Error(`${path}: That is not a supported picture file.`);
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file?.isFile()) throw new Error(`${path}: there is no such file`);
  if (written) return { name: basename(path), text: readFileSync(path, 'utf8') };
  if (file.size > DESIGN_IMAGE_MAX_BYTES) throw new Error(`${path}: The picture is larger than 8 MB.`);
  return { name: basename(path), data: `data:image/${kind};base64,${readFileSync(path).toString('base64')}` };
}

type Answer = { status: number; body: Record<string, unknown> };
export interface DesignCliDeps {
  readonly sync?: (options: { readonly into: string; readonly session: string }) => Promise<DesignSyncAnswer>;
  readonly call?: (method: string, path: string, body?: unknown) => Promise<Answer>;
  readonly syncWith?: (computer: string, into: string) => Promise<DesignTogetherAnswer>;
  readonly remote?: (computer: string, args: readonly string[], input: string | undefined) => Promise<number>;
  readonly show?: (link: string) => Promise<boolean>;
  readonly webBase?: () => Promise<string | null>;
  readonly linkDir?: string;
  readonly stdin?: () => string;
  readonly out?: (line: string) => void;
  readonly fail?: (line: string) => void;
}

async function callLocal(method: string, path: string, body?: unknown): Promise<Answer> {
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  if (!base || !token) throw new Error('Elanous is not running on this computer');
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> };
}

const runThere = async (computer: string, args: readonly string[], input: string | undefined): Promise<number> =>
  (await overSsh(computer, designLine(args), { input })).code;

/** The app of the person who is signed in at this computer comes to the board. */
function showHere(link: string): Promise<boolean> {
  const [program, args] = process.platform === 'darwin' ? ['open', [link]] as const
    : process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '', link]] as const : ['xdg-open', [link]] as const;
  return new Promise((done) => {
    const child = spawn(program, [...args], { stdio: 'ignore' });
    child.once('error', () => done(false));
    child.once('close', (code) => done(code === 0));
  });
}

/** The address other devices of the private network use, e.g. https://<computer>.<net>.ts.net:31415. */
export async function tailnetBase(): Promise<string | null> {
  const { runNexusShow } = await import('./nexus-show.js');
  const url = (await runNexusShow({ format: 'json', out: { log: () => {}, error: () => {} } })).urls?.rest.tailnet;
  if (url) return new URL(url).origin;
  // A server behind its own private-network gate names its address in the gate's policy.
  try {
    const policy = parse(readFileSync(join(getElanousConfigDir(), 'nexus-tailnet-policy.yaml'), 'utf8')) as { operator?: { address?: unknown } } | null, address = policy?.operator?.address;
    return typeof address === 'string' && new URL(address).protocol === 'https:' ? new URL(address).origin : null;
  } catch { return null; }
}

const HELP = `
Steps for «change» are JSON, one list: add-frame · set-frame · copy-frame · remove-frame · pick-frame · add-layer · set-layer · copy-layer · order-layer · group-layers · ungroup-layer · remove-layer · make-main (one original, its copies follow) · like-main · let-go · add-embed · set-embed (a written document that stands on the board) · lay-on · lay-off (a logo on a photo)
  [{"op":"add-frame","id":"a","title":"First","width":1024,"height":1024,"gradient":{"from":"#3d5bd0","to":"#141c42","angle":180},
    "layers":[{"id":"mark","svg":"<svg viewBox='0 0 24 24'><path d='...' fill='#ffffff'/></svg>","at":{"x":200,"y":200,"w":624,"h":624}}]},
   {"op":"set-layer","frame":"a","layer":"mark","style":{"fill":"#e95047"},"at":{"rotate":12}},
   {"op":"add-embed","frame":"a","id":"plan","at":{"x":24,"y":24,"w":440,"h":560},"embed":{"kind":"markdown","doc":"docs/plan.md"}},
   {"op":"add-embed","frame":"a","embed":{"kind":"markdown","name":"notes","text":"# Notes"}}]
  An embed with «doc» follows that file of the project. One with «text» becomes a new file under docs/embeds; {"op":"set-embed","frame":"a","layer":"plan","text":".."} writes the file, "doc":".." shows another one.
  A logo on a sign, door or card of a photo: {"op":"lay-on","frame":"a","layer":"logo","corners":[{"x":..,"y":..} four times: top left, top right, bottom right, bottom left, in the frame],"fit":"inside|fill","size":0.8,"printed":true}; lay-off makes it flat again.
Examples
  eln design new "App icon" --on <computer> --open
  eln design change app-icon steps.json --on <computer>
  eln design ask app-icon "Show me three" --on <computer>
  eln design put trip IMG_0412.HEIC IMG_0413.jpg plan.md --frame a
  eln design docs ask docs/plan.excalidraw "two servers behind the load balancer" --on <computer>
  eln design see app-icon
  eln design verify-screen app-icon frame-1 run-1 recipe.json
Screen recipe / 화면 레시피 (frame is supplied on the command line / 프레임은 명령에서 지정):
  {"id":"review","url":"https://example.test/","steps":[{"kind":"open","url":"https://example.test/"}],"contract":{"kind":"layout-contract@1","visible":["layer-id"],"hidden":[],"minWidth":{}}}`;

type Shared = { on?: string; open?: boolean; [key: string]: unknown };

export function registerDesignCommands(program: Command, deps: DesignCliDeps = {}): void {
  const call = deps.call ?? callLocal, out = deps.out ?? ((line: string) => console.log(line));
  const stdin = deps.stdin ?? (() => readFileSync(0, 'utf8'));
  const fail = deps.fail ?? ((line: string) => { console.error(line); process.exitCode = 1; });
  const boards = '/v1/design/boards';
  const at = (id: string): string => {
    if (!BOARD.test(id)) throw new Error('That is not a board name');
    return `${boards}/${encodeURIComponent(id)}`;
  };
  const ask = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const answer = await call(method, path, body);
    if (answer.body.ok !== true) throw new Error(String(answer.body.why ?? answer.body.reason ?? `The board answered ${answer.status}`));
    return answer.body;
  };
  const open = async (id: string): Promise<void> => {
    at(id);
    if (!await (deps.show ?? showHere)(`elanous://design/${encodeURIComponent(id)}`)) throw new Error('The Elanous app did not open');
  };
  const design = program.command('design').description('Draw on the Elanous Design board from a conversation, here or on another computer (--on)').addHelpText('after', HELP);

  /** Here, or the same words on the other computer. `here` answers the board that --open then shows. */
  const run = (words: (options: Shared, args: readonly string[]) => string[], here: (options: Shared, args: readonly string[], input: string | undefined) => Promise<string | void>,
    reads: (args: readonly string[]) => string | undefined = () => undefined) => async (...given: unknown[]): Promise<void> => {
    const options = given.at(-2) as Shared, args = given.slice(0, -2).flat().filter((a): a is string => typeof a === 'string');
    try {
      if (options.on !== undefined && !isComputerName(options.on)) throw new Error('--on takes the name of a computer from your ssh settings');
      const input = reads(args);
      if (options.on === undefined) {
        const board = await here(options, args, input);
        if (options.open) await open(board ?? args[0]!);
        return;
      }
      const code = await (deps.remote ?? runThere)(options.on, [...words(options, args), ...(options.open ? ['--open'] : [])], input);
      if (code !== 0) fail(`${options.on} answered with ${code}`);
    } catch (error) { fail(error instanceof Error ? error.message : String(error)); }
  };
  const on = (command: Command, opens = false): Command => {
    command.option('--on <computer>', 'the computer whose board it is (a name of ~/.ssh/config)');
    return opens ? command.option('--open', 'show it in the app') : command;
  };

  on(design.command('ls').description('The boards, newest first')).action(run(() => ['ls'], async () => {
    const rows = (await ask('GET', boards)).boards as Array<{ id: string; title: string; updatedAt?: string }>;
    out(rows.length ? rows.map((b) => [b.id, b.title, b.updatedAt ?? ''].join('\t')).join('\n') : 'No board yet: eln design new "<title>"');
  }));
  on(design.command('new <title>').description('A new empty board'), true).action(run((_o, [title]) => ['new', title!], async (_o, [title]) => {
    const board = (await ask('POST', boards, { title })).board as DesignBoard;
    out(board.id);
    return board.id;
  }));
  on(design.command('rename <board> <name>').description('Rename a board')).action(run((_o, [id, name]) => ['rename', id!, name!], async (_o, [id, name]) => {
    out((await ask('POST', at(id!), { action: 'rename', name })).board ? 'renamed' : '');
  }));
  on(design.command('copy <board>').description('Copy a board')).action(run((_o, [id]) => ['copy', id!], async (_o, [id]) => { out((await ask('POST', at(id!), { action: 'copy-board' })).board ? 'copied' : ''); }));
  on(design.command('put-away <board>').description('Put a board away')).action(run((_o, [id]) => ['put-away', id!], async (_o, [id]) => { await ask('POST', at(id!), { action: 'put-away' }); out('put away'); }));
  on(design.command('take-back <board>').description('Take a board back')).action(run((_o, [id]) => ['take-back', id!], async (_o, [id]) => { await ask('POST', at(id!), { action: 'take-back' }); out('taken back'); }));
  on(design.command('see <board>').description('Frames and layers as text (--json: the whole board)').option('--json')).action(run((o, [id]) => ['see', id!, ...(o.json ? ['--json'] : [])], async (options, [id]) => {
    const board = (await ask('GET', at(id!))).board as DesignBoard;
    out(options.json ? JSON.stringify(board) : describeBoard(board));
  }));
  on(design.command('verify-screen <board> <frame> <run> [file]').description('Replay a screen recipe and check a frame / 화면 레시피를 재생해 프레임 검증 (JSON file or stdin)'))
    .action(run((_o, [id, frame, runId]) => ['verify-screen', id!, frame!, runId!], async (_o, [id, frame, runId], input) => {
      const recipe = JSON.parse(input!) as unknown;
      if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) throw new Error('Recipe must be a JSON object / 레시피는 JSON 객체여야 합니다');
      const answer = await ask('POST', at(id!), { action: 'verify-screen', runId, recipe: { ...recipe, frameId: frame } });
      out(JSON.stringify(answer));
    }, ([,,, file]) => (file && file !== '-' ? readFileSync(file, 'utf8') : stdin())));
  on(design.command('check <board> [frame]').description('What a person would trip over in the drawing: words hard to read, hidden or cut, buttons too small').option('--fix', 'repair what one step repairs'))
    .action(run((o, [id, frame]) => ['check', id!, ...(frame ? [frame] : []), ...(o.fix ? ['--fix'] : [])], async (options, [id, frame]) => {
      const look = (board: DesignBoard) => board.frames.filter((f) => isFreeFrame(f) && (!frame || f.id === frame)).map((f) => checkDrawing(board, f.id));
      let board = (await ask('GET', at(id!))).board as DesignBoard;
      if (frame && !board.frames.some((f) => f.id === frame)) throw new Error(`There is no frame ${frame}`);
      const steps = options.fix ? repairs(board, look(board).flatMap((c) => c.faults)) : [];
      if (steps.length) { board = (await ask('POST', at(id!), { action: 'canvas-ops', ops: steps })).board as DesignBoard; out(`${steps.length} repaired`); }
      out(describeCheck(board, look(board)) || 'No free drawing to check');
    }));
  on(design.command('change <board> [file]').description('Apply steps from a JSON file or from standard input'), true).action(run((_o, [id]) => ['change', id!], async (_o, [id], input) => {
    const steps = JSON.parse(input!) as unknown;
    const answer = await ask('POST', at(id!), { action: 'canvas-ops', ops: Array.isArray(steps) ? steps : (steps as { ops?: unknown }).ops });
    const made = (answer.made as string[]).join(' ');
    out(`${made ? `made: ${made}\n` : ''}${String(answer.summary)}`);
  }, ([, file]) => (file && file !== '-' ? readFileSync(file, 'utf8') : stdin())));
  on(design.command('put <board> <files...>').description('Bring pictures (PNG, JPG, WebP, GIF, iPhone HEIC) and written documents (.md) of this computer onto a board: into a frame, or each as a frame of its own').option('--frame <id>', 'the frame they go into'), true)
    .action(run((o, [id]) => ['put', id!, '-', ...(typeof o.frame === 'string' ? ['--frame', o.frame] : [])], async (options, [id], input) => {
      const files = JSON.parse(input!) as readonly BoardFile[], board = (await ask('GET', at(id!))).board as DesignBoard;
      const frame = board.frames.find((f) => f.id === options.frame);
      if (options.frame !== undefined && !frame) throw new Error(`There is no frame ${String(options.frame)}`);
      const kept: { name: string; width: number; height: number; dataUrl?: string; text?: string }[] = [];
      for (const { name, data, text } of files) {
        const bare = name.replace(/\.\w+$/u, '');
        if (text !== undefined) { kept.push({ name: bare, text, ...embedSize('markdown', frame) }); continue; }
        const picture = await ask('POST', at(id!), { action: 'upload-asset', name, dataUrl: data }).catch((error: unknown) => { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`); });
        kept.push({ name: bare, dataUrl: String(picture.dataUrl), width: Number(picture.width), height: Number(picture.height) });
      }
      const places = frame ? picturePlaces(frame, kept) : [];
      const layer = (p: typeof kept[number], spot: Spot) => p.text !== undefined ? { name: p.name, at: spot, embed: { kind: 'markdown', name: p.name, text: p.text } } : { name: p.name, kind: 'image', imageSrc: p.dataUrl, at: spot, style: { fit: 'cover' } };
      const answer = await ask('POST', at(id!), { action: 'canvas-ops', ops: kept.map((p, i) => frame ? { op: 'add-layer', frame: frame.id, layer: layer(p, places[i]!) }
        : { op: 'add-frame', title: p.name, width: p.width, height: p.height, layers: [layer(p, { x: 0, y: 0, w: p.width, h: p.height })] }) });
      const made = (answer.made as string[]).join(' ');
      out(`made: ${made}\n${String(answer.summary)}`);
    }, ([, ...files]) => (files.length === 1 && files[0] === '-' ? stdin() : JSON.stringify(files.map(boardFile)))));
  on(design.command('ask <board> <words>').description('Say it in words; the assistant draws').option('--frame <id>', 'the draft it is about'), true)
    .action(run((o, [id, words]) => ['ask', id!, words!, ...(typeof o.frame === 'string' ? ['--frame', o.frame] : [])], async (options, [id, words]) => {
      const answer = await ask('POST', at(id!), { action: 'canvas-ask', text: words, ...(options.frame ? { frame: options.frame } : {}) });
      out([answer.say, answer.summary].filter(Boolean).join('\n'));
    }));
  on(design.command('real <board> <frame>').description('Make a realistic screen beside a wireframe'), true)
    .action(run((_o, [id, frame]) => ['real', id!, frame!], async (_o, [id, frame]) => {
      const answer = await ask('POST', at(id!), { action: 'canvas-ask', text: makeItRealWish(frame!), frame: frame! });
      out([answer.say, answer.summary].filter(Boolean).join('\n'));
    }));
  on(design.command('undo <board>').description('Take back the last change')).action(run((_o, [id]) => ['undo', id!], async (_o, [id]) => {
    out(describeBoard((await ask('POST', at(id!), { action: 'undo' })).board as DesignBoard));
  }));
  on(design.command('picture <board> [frame]').description('Save a frame, or without a name all frames on one sheet, as PNG, SVG and HTML in the project').option('--scale <n>', '1, 2 or 3: how sharp the PNG is', '1').option('--device', 'with the phone, tablet or window around it'))
    .action(run((o, [id, frame]) => ['picture', id!, ...(frame ? [frame] : []), '--scale', String(o.scale), ...(o.device ? ['--device'] : [])], async (o, [id, frame]) => {
    out(((await ask('POST', at(id!), { action: 'export-frame', ...(frame ? { frameId: frame } : { sheet: true }), scale: Number(o.scale), body: o.device === true })).files as string[]).join('\n'));
  }));
  registerDesignDocsCommands(design, { on, run, ask, out });
  on(design.command('link [board]').description('A web link that opens the drawing boards, or one of them, on a phone of the same private network')
    .option('--days <n>', 'how long it lives', String(DESIGN_LINK_DAYS)).option('--look-only', 'nothing can be changed with it')
    .option('--docs', '문서도 함께 보이기 (off): whoever has the link can also read every file under docs/ of this project · only without a board name'))
    .action(run((o, [id]) => ['link', ...(id ? [id] : []), '--days', String(o.days), ...(o.lookOnly ? ['--look-only'] : []), ...(o.docs ? ['--docs'] : [])], async (o, [id]) => {
      const list = await ask('GET', boards) as { repoRoot?: string | null; boards?: { id: string }[] };
      if (!list.repoRoot) throw new Error('There is no design folder yet: make a board first');
      if (id && !list.boards?.some((b) => b.id === id)) throw new Error('There is no board with that name');
      if (id && o.docs) throw new Error('Documents can be shown only by a link for every board: leave the board name out');
      const base = await (deps.webBase ?? tailnetBase)();
      if (!base) throw new Error('This computer has no address on the private network');
      const made = makeDesignLink({ folder: list.repoRoot, ...(id ? { boards: [id] } : {}), look: o.lookOnly === true, docs: o.docs === true, days: Number(o.days) }, deps.linkDir);
      out(`${base}${DESIGN_LINK_PATH}${made.key}`);
      out(`until ${made.expiresAt.slice(0, 10)} · end it: eln design unlink ${made.id}`);
      if (!id) out(o.docs ? '문서 포함: whoever has this link can read every file under docs/ of this project, and change none' : '문서도 함께 보이기: off · with --docs, whoever has the link can also read every file under docs/ of this project');
    }));
  on(design.command('links').description('The web links that are open')).action(run(() => ['links'], async () => {
    for (const l of listDesignLinks(deps.linkDir)) out(`${l.id}  ${l.app ? `app ${l.app}` : l.boards?.join(', ') ?? 'every board'}  ${l.look ? 'look only' : 'can draw'}${l.docs ? '  문서 포함' : ''}  until ${l.expiresAt.slice(0, 10)}`);
  }));
  on(design.command('unlink <id>').description('End a web link at once')).action(run((_o, [id]) => ['unlink', id!], async (_o, [id]) => {
    if (!endDesignLink(id!, deps.linkDir)) throw new Error('There is no open link with that name');
    out('ended');
  }));
  design.command('sync').description('Keep the documents of this computer and your cloud space the same (the app does this on its own), or of two computers of yours (--with)')
    .option('--with <computer>', 'the other computer (a name of ~/.ssh/config): the documents of both become the same').addOption(new Option('--with-line').hideHelp())
    .option('--session-stdin', 'read the sign-in from standard input without saving it').option('--json')
    .action(async (options: { with?: string; withLine?: boolean; sessionStdin?: boolean; json?: boolean }) => {
      try {
        const { ownDesignRoot, runDesignSync, savedMemberSession, syncDesignThroughLine, syncDesignWith } = await import('./design-sync-run.js');
        const intoFolder = async (): Promise<string> => {
          const list = await ask('GET', boards) as { repoRoot?: string | null; reason?: string | null };
          return list.repoRoot && list.reason !== 'no-directory' ? list.repoRoot : ownDesignRoot(); // a project folder that is gone is not made again
        };
        const both = ({ kept }: DesignSyncAnswer, whose: string): void => { for (const { title, copy } of kept) out(`Two computers changed "${title}": both versions were kept, ${whose} as "${copy}"`); };
        if (options.withLine) { await syncDesignThroughLine(await intoFolder()); return; }
        if (options.with !== undefined) {
          if (!isComputerName(options.with)) throw new Error('--with takes the name of a computer from your ssh settings');
          const { here, there } = await (deps.syncWith ?? syncDesignWith)(options.with, await intoFolder());
          if (options.json) { out(JSON.stringify({ ok: true, here, there })); return; }
          const same = here.state === 'synced' && there.state === 'synced';
          out(`${same ? `Both computers have the same documents` : `Not finished (${here.state}, ${there.state}): say it again`} · came here ${here.received} · went to ${options.with} ${there.received}`);
          both(here, 'the one from here'); both(there, `the one from ${options.with}`);
          return;
        }
        const session = options.sessionStdin ? stdin().split('\n')[0]!.trim() : savedMemberSession();
        if (!session) throw new Error('Sign in to Elanous first');
        const answer = await (deps.sync ?? runDesignSync)({ into: await intoFolder(), session });
        out(options.json ? JSON.stringify({ ok: true, ...answer }) : answer.state === 'ask' ? 'Nothing was sent: open Design in the app and say whether your designs may also be kept in your cloud' : answer.state === 'off' ? 'Nothing was sent: «Designs in the cloud» is off in the settings of the app' : `${answer.state} · sent ${answer.sent} · received ${answer.received}${answer.needBytes ? ` · ${answer.needBytes} more bytes are needed` : ''}`);
        if (!options.json) both(answer, 'yours');
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        if (options.json) { out(JSON.stringify({ ok: false, code: why })); process.exitCode = 1; } else fail(why);
      }
    });
  on(design.command('open <board>').description('Show the board in the app')).action(run((_o, [id]) => ['open', id!], async (_o, [id]) => open(id!)));
}
