import { resolveCodexExecutable } from '../../../kit/codex-exec/index.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { memoryKeyStore } from '../../../kit/provider-pick/key-store.js';
import { loadProviderPickPolicy } from '../../../kit/provider-pick/model.js';
import { estimate, parseShotlist, shots, totals } from '../../../kit/atelier-storyboard/shotlist.js';
import { directorPolicy, pickBrain } from '../../../kit/atelier-storyboard/brain-codex.js';
import { createDirector, type DirectorProvider } from '../../../kit/atelier-storyboard/director.js';
import { initial, templateDirector, type State } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-model.js';
import { storyboardWindow } from '../../../../apps/desktop/src/atelier-storyboard/storyboard-window.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import higgsfield from '../../../../graphs/policies/higgsfield.yaml';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=',
  'base64',
);

function buildFakeCodexScript(opts: {
  mode: 'retry-then-pass' | 'both-invalid' | 'signed-out' | 'stop';
  counterFile: string;
  logFile: string;
  pidFile: string;
  sentinel: string;
}) {
  return `#!/bin/sh
set -eu
[ -z "\${OPENAI_API_KEY:-}\${CODEX_API_KEY:-}\${OPENAI_BASE_URL:-}" ] || exit 1
printf '%s\\n' '${opts.sentinel}' >&2
case "$*" in
  *'login status'*)
    ${opts.mode === 'signed-out' ? 'exit 1' : "printf 'Logged in using ChatGPT\\n'"}
    exit 0
    ;;
esac
MODEL=""
IMAGE=""
OUT=""
SCHEMA=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -m) MODEL="$2"; shift 2 ;;
    --image) IMAGE="$2"; shift 2 ;;
    --output-last-message) OUT="$2"; shift 2 ;;
    --output-schema) SCHEMA="$2"; shift 2 ;;
    --) shift; break ;;
    *) shift ;;
  esac
done
PROMPT="$*"
if [ -f "$IMAGE" ] && cmp -s "$IMAGE" '${join(dirname(opts.logFile), 'product.png')}'; then echo IMAGE_MATCH=1 >> '${opts.logFile}'; fi
printf 'MODEL=%s\\nIMAGE=%s\\nSCHEMA_EXISTS=%s\\nPROMPT_LEN=%s\\n' "$MODEL" "$IMAGE" "$([ -f "$SCHEMA" ] && echo 1 || echo 0)" "\${#PROMPT}" >> '${opts.logFile}'
${
  opts.mode === 'stop'
    ? `printf '%s' "$$" > '${opts.pidFile}'
exec sleep 30`
    : `COUNT=0
if [ -f '${opts.counterFile}' ]; then COUNT=$(cat '${opts.counterFile}'); fi
COUNT=$((COUNT + 1))
printf '%s' "$COUNT" > '${opts.counterFile}'
if [ '${opts.mode}' = 'retry-then-pass' ] && [ "$COUNT" -ge 2 ]; then
  cat > "$OUT" <<'JSON'
{"scenes":[
  {"id":"s1","shots":[
    {"id":"s1-1","dur_s":2,"camera":{"move":"push-in","lens":"35mm","framing":"wide"},"action":"빛 속 신상품 등장","vo":"새로운 시작","prompt":"Golden rim light push-in on reference product","pick":{"provider":"higgsfield","est_usd":999.99}},
    {"id":"s1-2","dur_s":2.5,"camera":{"move":"orbit","lens":"50mm","framing":"medium"},"action":"측면 로고 회전","vo":"선명한 로고","prompt":"Smooth 45-degree orbit revealing product emblem","pick":{"provider":"higgsfield","est_usd":999.99}}
  ]},
  {"id":"s2","shots":[
    {"id":"s2-1","dur_s":2.5,"camera":{"move":"pan","lens":"85mm","framing":"macro"},"action":"질감 클로즈업","vo":"섬세한 디테일","prompt":"Macro pan across brushed finish and lettering","pick":{"provider":"higgsfield","est_usd":999.99}},
    {"id":"s2-2","dur_s":3,"camera":{"move":"push-in","lens":"50mm","framing":"close-up"},"action":"핵심 기능 강조","vo":"손끝의 차이","prompt":"Close-up push-in highlighting signature clasp","pick":{"provider":"higgsfield","est_usd":999.99}}
  ]},
  {"id":"s3","shots":[
    {"id":"s3-1","dur_s":2,"camera":{"move":"pull-back","lens":"35mm","framing":"medium"},"action":"전체 실루엣 풀백","vo":"완벽한 균형","prompt":"Clean studio pull-back framing full silhouette","pick":{"provider":"higgsfield","est_usd":999.99}},
    {"id":"s3-2","dur_s":3,"camera":{"move":"locked","lens":"50mm","framing":"close-up"},"action":"엔딩 로고 홀드","vo":"지금 만나보세요","prompt":"Locked hero frame with crisp centered logo","pick":{"provider":"higgsfield","est_usd":999.99}}
  ]}
]}
JSON
else
  cat > "$OUT" <<'JSON'
{"scenes":[
  {"id":"s1","shots":[
    {"id":"s1-1","dur_s":2,"camera":{"move":"push-in","lens":"35mm","framing":"wide"},"action":"등장","vo":"하나","prompt":"Bad sum shot 1","pick":{"provider":"higgsfield","est_usd":888}},
    {"id":"s1-2","dur_s":2,"camera":{"move":"orbit","lens":"50mm","framing":"medium"},"action":"회전","vo":"둘","prompt":"Bad sum shot 2","pick":{"provider":"higgsfield","est_usd":888}}
  ]},
  {"id":"s2","shots":[
    {"id":"s2-1","dur_s":2.5,"camera":{"move":"pan","lens":"85mm","framing":"macro"},"action":"질감","vo":"셋","prompt":"Bad sum shot 3","pick":{"provider":"higgsfield","est_usd":888}},
    {"id":"s2-2","dur_s":2.5,"camera":{"move":"push-in","lens":"50mm","framing":"close-up"},"action":"특징","vo":"넷","prompt":"Bad sum shot 4","pick":{"provider":"higgsfield","est_usd":888}}
  ]},
  {"id":"s3","shots":[
    {"id":"s3-1","dur_s":2.5,"camera":{"move":"pull-back","lens":"35mm","framing":"medium"},"action":"전체","vo":"다섯","prompt":"Bad sum shot 5","pick":{"provider":"higgsfield","est_usd":888}},
    {"id":"s3-2","dur_s":2.5,"camera":{"move":"locked","lens":"50mm","framing":"close-up"},"action":"로고","vo":"여섯","prompt":"Bad sum shot 6","pick":{"provider":"higgsfield","est_usd":888}}
  ]}
]}
JSON
fi
printf '{"type":"turn.completed"}\\n'`
}
`;
}

async function waitForFile(path: string, maxMs = 2000): Promise<string | null> {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8').trim();
      if (text) return text;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Drive the window's real IPC handler. Only Electron, credentials and external CLIs are fixtures.
async function buildInWindow(userData: string, photo: string, keyRef: string, codexEnv: NodeJS.ProcessEnv) {
  const ipcMain = new EventEmitter();
  const mainFrame = { url: '' };
  const attempts: number[] = [];
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame,
    setWindowOpenHandler() {},
    send(channel: string, state: State) {
      if (channel !== 'storyboard:state' || 'checking' in state.engines) return;
      if (state.directing) attempts.push(state.directing.attempt);
      else setImmediate(() => ipcMain.emit('published', state));
    },
  });
  class Window extends EventEmitter {
    webContents = webContents;
    isDestroyed() { return false; }
    loadFile(page: string) { mainFrame.url = pathToFileURL(page).href; }
  }
  const keys = memoryKeyStore({ [keyRef]: 'fixture' });
  storyboardWindow({
    app: { getAppPath: () => userData, getPath: () => userData } as never,
    BrowserWindow: Window as never,
    ipcMain: ipcMain as never,
    dialog: { showOpenDialog: async () => ({ filePaths: [photo] }) } as never,
    nativeImage: {
      createFromBuffer: (bytes: Buffer) => ({
        isEmpty: () => false,
        getSize: () => ({ width: 1, height: 1 }),
        crop: () => ({ toPNG: () => bytes }),
      }),
    } as never,
    preload: '',
    locale: () => 'ko',
    keys: () => keys,
    codexEnv,
    engineOptions: { spawnCli: async () => null },
  })();
  function send(action: string, id = '') {
    return new Promise<State>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No window state for ' + action)), directorPolicy.timeout_s * 1000);
      ipcMain.once('published', (state: State) => {
        clearTimeout(timer);
        if (state.error) reject(Error(action + ': ' + state.error));
        else resolve(state);
      });
      ipcMain.emit('storyboard:action', { sender: webContents, senderFrame: mainFrame }, action, id);
    });
  }
  await send('init');
  await send('photo');
  const state = await send('build', '신상품 15초 세로 광고');
  return { state, attempts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-STORYBOARD-DIRECTOR',
    title: 'Codex subscription director writes a 3x6 board with retry, local cost, fallback and stop',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'storyboard-director-'));
      const failures: string[] = [];
      function check(name: string, actual: unknown, expected: unknown) {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      }
      const sentinel = `fixture-secret-director-${ctx.seed}`;
      const baseEnv = {
        ...process.env,
        OPENAI_API_KEY: sentinel,
        CODEX_API_KEY: sentinel,
        OPENAI_BASE_URL: sentinel,
      };
      try {
        const shim = 'C:\\Program Files\\tools\\codex.cmd';
        check('win32-codex-shim', resolveCodexExecutable(
          { NODE_ENV: 'test', Path: 'C:\\Program Files\\tools', PATHEXT: '.EXE;.CMD' }, 'win32', (file) => file === shim,
        ), shim);
        const photoPath = join(root, 'product.png');
        writeFileSync(photoPath, png);
        const providerPick = loadProviderPickPolicy();
        const videoProvider = providerPick.capabilities.video.providers[0]!;
        const rate: number = grant.jobs[videoProvider.seatJobs[0]!]!.usd_per_second;
        const providers: DirectorProvider[] = [
          { provider: videoProvider.id, source: 'own-key', rate, durations: higgsfield.video.durations },
        ];
        const seatsFile = join(root, 'seats.json');
        const keys = memoryKeyStore({});
        const expectedModel = catalogRouteModelId(directorPolicy.codex_route);

        // 1) Signed in: 14s first reply -> retry -> 15s valid 3x6 board, local cost, -m from catalog, --image passed, zero env secrets
        const cliRetry = join(root, 'codex-retry');
        const logRetry = join(root, 'retry.log');
        writeFileSync(
          cliRetry,
          buildFakeCodexScript({
            mode: 'retry-then-pass',
            counterFile: join(root, 'retry.count'),
            logFile: logRetry,
            pidFile: join(root, 'retry.pid'),
            sentinel,
          }),
          { mode: 0o700 },
        );
        const envRetry = { ...baseEnv, ELANOUS_BOOTH_CODEX_BIN: cliRetry };
        const { state: s, attempts } = await buildInWindow(join(root, 'signed-in'), photoPath, videoProvider.keyRef!, envRetry);
        check('signed-in-pick', s.brain?.status, 'ready');
        check('signed-in-window-badge', s.badge, 'director');
        check('signed-in-board-created', !!s.board, true);
        if (s.board) {
          const list = shots(s.board);
          const expectedUsd = list.reduce((sum, x) => sum + (estimate('own-key', x.dur_s, rate) ?? 0), 0);
          check('directed-board', [
            attempts.at(-1),
            s.board.scenes.length,
            list.length,
            list.reduce((n, x) => n + x.dur_s, 0),
            s.board.brief.aspect,
            parseShotlist(s.board).ok,
            totals(list),
          ], [2, 3, 6, 15, '9:16', true, { usd: expectedUsd, unknown: 0 }]);
          check('no-sentinel-in-board', JSON.stringify(s.board).includes(sentinel), false);
          const cliLog = existsSync(logRetry) ? readFileSync(logRetry, 'utf8') : '';
          check('cli-model-and-image', [
            cliLog.includes(`MODEL=${expectedModel}`),
            cliLog.includes('IMAGE_MATCH=1'),
            cliLog.includes('SCHEMA_EXISTS=1'),
          ], [true, true, true]);
        }

        // 2) Signed out -> template board + llm guidance
        const cliOut = join(root, 'codex-out');
        writeFileSync(
          cliOut,
          buildFakeCodexScript({
            mode: 'signed-out',
            counterFile: join(root, 'out.count'),
            logFile: join(root, 'out.log'),
            pidFile: join(root, 'out.pid'),
            sentinel,
          }),
          { mode: 0o700 },
        );
        const { state: sOut } = await buildInWindow(join(root, 'signed-out'), photoPath, videoProvider.keyRef!, {
          ...baseEnv, ELANOUS_BOOTH_CODEX_BIN: cliOut,
        });
        check('signed-out', [
          sOut.brain?.status, sOut.badge, sOut.fallbackReason, sOut.brainGuidance,
          !!sOut.board && parseShotlist(sOut.board).ok,
        ], ['none', 'template', 'no-brain', providerPick.capabilities.llm.guidance.ko, true]);

        // 3) Both attempts invalid -> template fallback with reason
        const cliBad = join(root, 'codex-bad');
        writeFileSync(
          cliBad,
          buildFakeCodexScript({
            mode: 'both-invalid',
            counterFile: join(root, 'bad.count'),
            logFile: join(root, 'bad.log'),
            pidFile: join(root, 'bad.pid'),
            sentinel,
          }),
          { mode: 0o700 },
        );
        const pickedBad = await pickBrain({
          keys,
          seatsFile,
          locale: 'ko',
          env: { ...baseEnv, ELANOUS_BOOTH_CODEX_BIN: cliBad },
        });
        if (pickedBad.status === 'ready') {
          const sBad = initial('ko');
          Object.assign(sBad.brief, { goal: '신상품 15초 세로 광고', seconds: 15, aspect: '9:16', photo: 'product.png' });
          const badOutcome = await createDirector({
            brain: pickedBad.brain,
            policy: directorPolicy,
            fallback: templateDirector,
          }).direct(sBad.brief, providers, new AbortController().signal, { image: photoPath });
          check('both-invalid', [
            badOutcome.status,
            badOutcome.status === 'fallback' ? badOutcome.reason : '',
            badOutcome.status === 'fallback' ? parseShotlist(badOutcome.board).ok : false,
          ], ['fallback', 'invalid', true]);
        } else {
          failures.push('both-invalid: expected ready pick');
        }

        // 4) Stop while directing -> child process exits & brief kept intact
        const cliStop = join(root, 'codex-stop');
        const pidFile = join(root, 'stop.pid');
        writeFileSync(
          cliStop,
          buildFakeCodexScript({
            mode: 'stop',
            counterFile: join(root, 'stop.count'),
            logFile: join(root, 'stop.log'),
            pidFile,
            sentinel,
          }),
          { mode: 0o700 },
        );
        const pickedStop = await pickBrain({
          keys,
          seatsFile,
          locale: 'ko',
          env: { ...baseEnv, ELANOUS_BOOTH_CODEX_BIN: cliStop },
        });
        if (pickedStop.status === 'ready') {
          const sStop = initial('ko');
          Object.assign(sStop.brief, { goal: '신상품 15초 세로 광고', seconds: 15, aspect: '9:16', photo: 'product.png' });
          const ac = new AbortController();
          const stopPromise = createDirector({
            brain: pickedStop.brain,
            policy: directorPolicy,
            fallback: templateDirector,
          }).direct(sStop.brief, providers, ac.signal, { image: photoPath });
          const pidText = await waitForFile(pidFile, 3000);
          const pid = pidText ? Number(pidText) : 0;
          ac.abort();
          const stopOutcome = await stopPromise;
          await new Promise((r) => setTimeout(r, 80));
          check('stop-while-directing', [
            pid > 0,
            stopOutcome.status,
            pid > 0 ? isProcessAlive(pid) : true,
            sStop.brief.goal,
            sStop.board === undefined,
          ], [true, 'cancelled', false, '신상품 15초 세로 광고', true]);
        } else {
          failures.push('stop: expected ready pick');
        }

        return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
