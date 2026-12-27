import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import type { PlaybookAction, PlaybookDriver, DriverContext, PlaybookStep } from './types.js';
import { matchesExpectation } from './expectations.js';

export interface AppDriverOptions {
  port: number;
  fetch?: typeof fetch;
  baseUrl?: string;
  webSocket?: typeof WebSocket;
  timeoutMs?: number;
}

type AppStartInput = { machine: { id: string; kind: string; entry: { ssh?: string; prlctl?: string } }; commit: string; /** Nobody asked for this exact commit: when the machine does not hold it, its newest round is used and named. */ orNewest?: boolean; runDir: string; home: string };
type CdpMessage = { id?: number; result?: Record<string, unknown>; error?: unknown };
type CdpSocket = WebSocket & { onopen?: ((event: Event) => void) | null; onmessage?: ((event: MessageEvent) => void) | null; onerror?: ((event: Event) => void) | null; onclose?: (() => void) | null };

const CLICK_READY_MS = 3_000; // not-policy: a button that cannot be pressed for three seconds is broken for a person too
const TUNNEL_WAIT_MS = 20_000; // not-policy: an ssh port forward opens within a few seconds or not at all
const STARTUP_WAIT_MS = 90_000; // not-policy: the live walker allows ninety seconds for service and main page readiness
const STARTUP_POLL_MS = 500; // not-policy: readiness polling interval, below the walker's one-second observation cadence
const MENU_SETTLE_MS = 1_800; // not-policy: native menu click settle time copied from the live walker
const sleep = (ms: number) => new Promise<void>(resolveSleep => setTimeout(resolveSleep, ms)); // wait: the one pause of this driver; every caller gives its own time
const esc = (value: unknown) => JSON.stringify(value);

/** Start the app and its service from one commit-owned live-round folder. */
export async function startAppOnTestMachine(input: AppStartInput): Promise<{ pid: number; servicePid: number; debugPort: number; inspectorPort: number; servicePort: number; commit: string; stop: () => Promise<void> }> {
  if (input.machine.entry.prlctl) throw new Error('not-measured: Windows app start uses the VM walker and is unavailable to this runner');
  const host = input.machine.entry.ssh;
  if (!host) throw new Error('not-measured: test machine has no ssh entry');
  if (!/^[0-9a-f]{7,40}$/i.test(input.commit)) throw new Error(`not-measured: missing commit ${input.commit || '<empty>'}`);
  const localDebugPort = await freePort();
  const localInspectorPort = await freePort();
  const remoteHome = '$' + 'HOME';
  const runName = input.runDir.split('/').pop() ?? 'run';
  const remote = [
    'set -eu',
    `R="${remoteHome}/.elanous-test-playbooks/${runName}"; C=${shellQuote(input.commit)}; BUN="${remoteHome}/.local/share/elanous/bin/bun"; mkdir -p "$R/home/profile" "$R/home/.elanous" "$R/work" "$R/test"`,
    // The marker, app, and service are resolved from one round directory. Empty or malformed commits never reach find/grep.
    `ROUND=""; NEWEST=""; NC=""; for D in $(ls -dt "${remoteHome}"/live-rounds/*); do [ -d "$D" ] || continue; M="$D/src/apps/pwa/out/elanous-pwa-build.json"; [ -f "$M" ] || continue; V=$("$BUN" -e 'const x=JSON.parse(await Bun.file(process.argv[1]).text()); console.log(x.commit||"")' "$M" 2>/dev/null || true); [ -n "$V" ] || continue; [ -x "$D/app/Elanous.app/Contents/MacOS/Elanous" ] || continue; [ -f "$D/src/bin/elanous.cjs" ] || continue; if [ "$V" = "$C" ]; then ROUND="$D"; break; fi; [ -n "$NEWEST" ] || { NEWEST="$D"; NC="$V"; }; done; if [ -z "$ROUND" ] && [ "${input.orNewest ? 1 : 0}" = 1 ] && [ -n "$NEWEST" ]; then ROUND="$NEWEST"; C="$NC"; fi; [ -n "$ROUND" ] || { echo "NOT_MEASURED:missing commit $C"; exit 42; }; APP="$ROUND/app/Elanous.app/Contents/MacOS/Elanous"; SERVICE="$ROUND/src/bin/elanous.cjs"`,
    // Each service/app pair gets loopback ports reserved for this run only.
    `free_port() { python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()'; }; SERVICE_PORT=$(free_port); MOCK_PORT=$(free_port); DEBUG_PORT=$(free_port); INSPECTOR_PORT=$(free_port)`,
    `cat >"$R/test/config.json" <<JSON\n{"llm":{"provider":"local","baseUrl":"http://127.0.0.1:$MOCK_PORT/v1","model":"test-playbook-mock"},"onboarding":{"completed":true}}\nJSON`,
    `cat >"$R/mock.mjs" <<'JS'\nconst answer = 'playbook-answer';\nBun.serve({ port: Number(process.env.PLAYBOOK_MOCK_PORT), fetch(req) { const url = new URL(req.url); if (url.pathname.endsWith('/models')) return Response.json({ object:'list', data:[{ id:'test-playbook-mock', object:'model' }] }); if (url.pathname.endsWith('/chat/completions')) return Response.json({ id:'test-playbook-answer', object:'chat.completion', choices:[{ index:0, message:{ role:'assistant', content:answer }, finish_reason:'stop' }] }); return Response.json({ ok:true }); } });\nJS`,
    `HOME="$R/home" PLAYBOOK_MOCK_PORT="$MOCK_PORT" nohup "$BUN" "$R/mock.mjs" >"$R/mock.log" 2>&1 < /dev/null & MP=$!; echo "$MP" >"$R/mock.pid"`,
    `HOME="$R/home" ELANOUS_HOME="$R/home/.local/share/elanous" ELANOUS_STATE_DIR="$R/home/.elanous" ELANOUS_CONFIG_DIR="$R/home/.elanous" ELANOUS_TOOL_CWD="$R/work" nohup "$BUN" "$SERVICE" --test="$R/test" nexus run --http-port "$SERVICE_PORT" --no-auto-build --no-auto-install --no-auto-restart >"$R/service.log" 2>&1 < /dev/null & SP=$!; echo "$SP" >"$R/service.pid"`,
    `ready=0; for _ in $(seq 1 ${Math.ceil(STARTUP_WAIT_MS / STARTUP_POLL_MS)}); do curl -fsS -m 1 -o /dev/null "http://127.0.0.1:$SERVICE_PORT/v1/health" && { ready=1; break; }; sleep ${STARTUP_POLL_MS / 1000}; done; [ "$ready" = 1 ] || { kill "$SP" "$MP" 2>/dev/null || true; echo "NOT_MEASURED:service did not answer on $SERVICE_PORT"; exit 43; }`,
    // A new profile stops at the two first-run questions. These are only local answers of this run's own profile: no account, no AI, no key.
    `mkdir -p "$R/home/profile"; printf '%s\\n' '{"account":"not-now","ai":"none"}' >"$R/home/profile/first-run-consent.json"`,
    `HOME="$R/home" ELANOUS_HOME="$R/home/.local/share/elanous" ELANOUS_STATE_DIR="$R/home/.elanous" ELANOUS_CONFIG_DIR="$R/home/.elanous" ELANOUS_DESKTOP_NO_UPDATE_CHECK=1 ELANOUS_DAEMON_URL="http://127.0.0.1:$SERVICE_PORT" nohup "$APP" --user-data-dir="$R/home/profile" --inspect=127.0.0.1:"$INSPECTOR_PORT" --remote-debugging-port="$DEBUG_PORT" --use-mock-keychain --lang=en -AppleLanguages '(en)' >"$R/app.log" 2>&1 < /dev/null & AP=$!; echo "$AP" >"$R/app.pid"`,
    `ready=0; for _ in $(seq 1 ${Math.ceil(STARTUP_WAIT_MS / STARTUP_POLL_MS)}); do LIST=$(curl -fsS -m 1 "http://127.0.0.1:$DEBUG_PORT/json/list" 2>/dev/null || true); echo "$LIST" | grep -Eq '"url"[[:space:]]*:[[:space:]]*"http://127\\.0\\.0\\.1:'"$SERVICE_PORT"'/app/' && { ready=1; break; }; sleep ${STARTUP_POLL_MS / 1000}; done; [ "$ready" = 1 ] || { kill "$AP" "$SP" "$MP" 2>/dev/null || true; echo "NOT_MEASURED:app main page did not appear on $SERVICE_PORT"; exit 44; }`,
    `printf "APP_PID=%s SERVICE_PID=%s MOCK_PID=%s DEBUG_PORT=%s INSPECTOR_PORT=%s SERVICE_PORT=%s ROOT=%s COMMIT=%s\\n" "$AP" "$SP" "$MP" "$DEBUG_PORT" "$INSPECTOR_PORT" "$SERVICE_PORT" "$R" "$C"`,
  ].join('\n'); // one command a line: the end mark of a here-document must stand alone
  let output: string;
  try { output = execFileSync('ssh', [host, 'bash', '-s'], { input: `main() {\n${remote}\n}\nmain </dev/null\n`, encoding: 'utf8', timeout: 2 * STARTUP_WAIT_MS + 30_000, stdio: ['pipe', 'pipe', 'pipe'] }); }
  catch (error) {
    const stdout = error && typeof error === 'object' && 'stdout' in error ? String((error as { stdout?: unknown }).stdout ?? '') : '';
    throw new Error(`not-measured: remote app start failed${stdout ? `: ${stdout.trim()}` : `: ${error instanceof Error ? error.message : String(error)}`}`);
  }
  const line = output.split(/\r?\n/).find(value => value.startsWith('APP_PID='));
  if (!line) throw new Error(`not-measured: ${output.trim() || `missing commit ${input.commit}`}`);
  const read = (key: string) => Number(new RegExp(`${key}=(\\d+)`).exec(line)?.[1]);
  const appPid = read('APP_PID'); const servicePid = read('SERVICE_PID'); const mockPid = read('MOCK_PID');
  const remoteDebugPort = read('DEBUG_PORT'); const remoteInspectorPort = read('INSPECTOR_PORT'); const servicePort = read('SERVICE_PORT');
  const debugTunnel = spawn('ssh', ['-N', '-L', `${localDebugPort}:127.0.0.1:${remoteDebugPort}`, host], { stdio: 'ignore' });
  const inspectorTunnel = spawn('ssh', ['-N', '-L', `${localInspectorPort}:127.0.0.1:${remoteInspectorPort}`, host], { stdio: 'ignore' });
  const app = { pid: appPid, servicePid, debugPort: localDebugPort, inspectorPort: localInspectorPort, servicePort, commit: /COMMIT=([0-9a-f]{7,40})/i.exec(line)?.[1] ?? input.commit,
    stop: async () => {
      for (const tunnel of [debugTunnel, inspectorTunnel]) if (tunnel.pid) { try { process.kill(tunnel.pid, 'SIGTERM'); } catch { /* already gone */ } }
      const stopRemote = `R="${remoteHome}/.elanous-test-playbooks/${runName}"; AP=$(cat "$R/app.pid" 2>/dev/null || true); SP=$(cat "$R/service.pid" 2>/dev/null || true); MP=$(cat "$R/mock.pid" 2>/dev/null || true); [ "$AP" = "${appPid}" ] && kill "$AP" 2>/dev/null || true; [ "$SP" = "${servicePid}" ] && kill "$SP" 2>/dev/null || true; [ "$MP" = "${mockPid}" ] && kill "$MP" 2>/dev/null || true`;
      try { execFileSync('ssh', [host, stopRemote], { stdio: 'ignore', timeout: 20_000 }); } catch { /* lease release still runs */ }
    } };
  // ssh opens its ports a moment after it starts; the first step must not meet a closed door.
  for (const port of [localDebugPort, localInspectorPort]) {
    const until = Date.now() + TUNNEL_WAIT_MS;
    let open = false;
    while (!open && Date.now() < until) {
      open = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2_000) }).then(r => r.ok, () => false); // not-policy: one short look at a loopback port
      if (!open) await new Promise(done => setTimeout(done, STARTUP_POLL_MS)); // wait: the tunnel is still opening
    }
    if (!open) { await app.stop(); throw new Error(`not-measured: the road to the app's port ${port} did not open`); }
  }
  return app;
}

function shellQuote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }
function freePort(): Promise<number> { return new Promise((resolvePort, reject) => { const server = createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const address = server.address(); const port = typeof address === 'object' && address ? address.port : 0; server.close(error => error ? reject(error) : resolvePort(port)); }); }); }

/** CDP driver: every observation selects the live main `/app/` page before using it. */
export function createAppDriver(options: AppDriverOptions): PlaybookDriver {
  const request = options.fetch ?? fetch;
  const base = options.baseUrl ?? `http://127.0.0.1:${options.port}`;
  const Socket = options.webSocket ?? (globalThis as unknown as { WebSocket?: typeof WebSocket }).WebSocket;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let page: { webSocketDebuggerUrl: string; url?: string } | null = null;
  let socket: CdpSocket | null = null;
  let sequence = 0;
  const pending = new Map<number, { resolve: (value: CdpMessage) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  const closeSocket = (clearPage = true) => {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('debugging port closed')); }
    pending.clear();
    try { socket?.close(); } catch { /* already closed */ }
    socket = null;
    if (clearPage) page = null;
  };
  const endpointFor = (ctx?: DriverContext) => ctx?.app && typeof ctx.app.debugPort === 'number' ? `http://127.0.0.1:${ctx.app.debugPort}` : base;
  const targetFor = (targets: Array<Record<string, unknown>>, ctx?: DriverContext) => {
    const servicePort = ctx?.app?.servicePort;
    const main = servicePort ? new RegExp(`^http://127\\.0\\.0\\.1:${servicePort}/app(?:/|$)`) : null;
    const pages = targets.filter(item => item.type === 'page' && typeof item.webSocketDebuggerUrl === 'string');
    return (main ? pages.find(item => typeof item.url === 'string' && main.test(item.url) && !item.url.includes('browser-toolbar') && !item.url.includes('right-panel-strip')) : undefined)
      ?? pages.find(item => typeof item.url === 'string' && /^https?:\/\/127\.0\.0\.1:\d+\/app(?:\/|$)/.test(item.url) && !item.url.includes('browser-toolbar') && !item.url.includes('right-panel-strip'))
      ?? (!main ? pages[0] : undefined);
  };
  const connect = async (ctx?: DriverContext) => {
    const response = await request(`${endpointFor(ctx)}/json/list`).catch(error => { throw new Error(`debugging port unreachable: ${error instanceof Error ? error.message : String(error)}`); });
    if (!response.ok) throw new Error(`app debugging port returned ${response.status}`);
    const targets = await response.json().catch(error => { throw new Error(`invalid debugging target list: ${error instanceof Error ? error.message : String(error)}`); }) as Array<Record<string, unknown>>;
    const target = targetFor(targets, ctx);
    if (!target || typeof target.webSocketDebuggerUrl !== 'string') throw new Error('app debugging port has no main /app page target');
    if (!Socket) throw new Error('WebSocket is unavailable for the app debugging driver');
    if (socket && page?.webSocketDebuggerUrl === target.webSocketDebuggerUrl) return;
    closeSocket();
    page = { webSocketDebuggerUrl: target.webSocketDebuggerUrl, url: typeof target.url === 'string' ? target.url : undefined };
    const ws = new Socket(page.webSocketDebuggerUrl) as CdpSocket;
    socket = ws;
    await new Promise<void>((resolveConnect, rejectConnect) => {
      const timer = setTimeout(() => rejectConnect(new Error('debugging WebSocket connect timed out')), timeoutMs); // wait: the longest a debugging connection may take before the step is not measured
      ws.onopen = () => { clearTimeout(timer); resolveConnect(); };
      ws.onerror = () => { clearTimeout(timer); rejectConnect(new Error('debugging WebSocket failed')); };
    });
    ws.onmessage = event => {
      let message: CdpMessage; try { message = JSON.parse(String(event.data)) as CdpMessage; } catch { return; }
      if (typeof message.id !== 'number') return;
      const entry = pending.get(message.id); if (!entry) return;
      pending.delete(message.id); clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(`CDP error: ${JSON.stringify(message.error)}`)); else entry.resolve(message);
    };
    ws.onclose = () => { if (socket === ws) closeSocket(); };
  };
  const ensureConnection = async (ctx?: DriverContext) => {
    const response = await request(`${endpointFor(ctx)}/json/list`).catch(error => { throw new Error(`debugging port unreachable: ${error instanceof Error ? error.message : String(error)}`); });
    if (!response.ok) throw new Error(`app debugging port returned ${response.status}`);
    const targets = await response.json() as Array<Record<string, unknown>>;
    const target = targetFor(targets, ctx);
    if (!target || typeof target.webSocketDebuggerUrl !== 'string') throw new Error('app debugging port has no main /app page target');
    if (!socket || !page || page.webSocketDebuggerUrl !== target.webSocketDebuggerUrl) await connect(ctx);
  };
  const call = async (method: string, params: Record<string, unknown> = {}, ctx?: DriverContext) => {
    await ensureConnection(ctx);
    if (!socket) throw new Error('debugging port closed');
    const id = ++sequence;
    return await new Promise<CdpMessage>((resolveCall, rejectCall) => {
      const timer = setTimeout(() => { pending.delete(id); rejectCall(new Error(`CDP timeout: ${method}`)); }, timeoutMs); // wait: the longest one answer of the app may take
      pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
      try { socket!.send(JSON.stringify({ id, method, params })); } catch (error) { pending.delete(id); clearTimeout(timer); rejectCall(error instanceof Error ? error : new Error(String(error))); }
    });
  };
  const evaluate = async (expression: string, ctx?: DriverContext) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, ctx);
    return (result.result?.result as { value?: unknown } | undefined)?.value;
  };
  // One way to name and find an element, for looking and for acting: a button is named by its label or its own words; a hidden one is not seen.
  const FIND = `const role=n=>String(n?.getAttribute?.('role')??({INPUT:'textbox',TEXTAREA:'textbox',BUTTON:'button',A:'link'}[n?.tagName]??'')).trim();const words=n=>String(n?.innerText??n?.textContent??'').trim();const name=n=>String(n?.getAttribute?.('aria-label')||(n?.tagName==='BUTTON'||role(n)==='button'||role(n)==='tab'||role(n)==='link'?words(n):'')||n?.getAttribute?.('placeholder')||n?.getAttribute?.('title')||'').trim();const shown=n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden'};const matches=(n,s)=>!!n&&((s.dataEl&&n.getAttribute('data-el')===s.dataEl)||(s.mark&&(n.hasAttribute('data-'+s.mark)||n.getAttribute('data-el')===s.mark||n.getAttribute('data-mark')===s.mark))||(s.role&&role(n)===s.role&&(!s.name||name(n)===s.name)));`;
  /** Acting uses the target; looking uses what the step expects to see, and the target only when it expects nothing visible. */
  const locator = (step: PlaybookStep, looking = false) => {
    const expected = step.expect?.visible && typeof step.expect.visible === 'object' ? step.expect.visible as Record<string, unknown> : undefined;
    const target = (looking ? expected ?? step.target : step.target ?? expected) ?? {};
    return esc({ role: typeof target.role === 'string' ? target.role : undefined, name: typeof target.name === 'string' ? target.name : undefined, dataEl: typeof target['data-el'] === 'string' ? target['data-el'] : (typeof target.dataEl === 'string' ? target.dataEl : undefined), mark: typeof target.mark === 'string' ? target.mark : undefined });
  };
  const inspectExpression = (step: PlaybookStep) => `(() => { const spec=${locator(step, true)}; const all=[...document.querySelectorAll('*')]; ${FIND} const text=words; const node=all.find(n=>matches(n,spec)&&shown(n))??null; const absentSpec=${esc(step.expect?.before&&typeof step.expect.before==='object'&&(step.expect.before as Record<string, unknown>).absent)}; const absent=absentSpec&&!all.some(n=>matches(n,absentSpec)&&shown(n)); const body=text(document.body); if(!node)return {text:body,visible:null,...(absentSpec?{absent}:{}),url:location.href}; const visible={...(spec.mark?{mark:spec.mark}:{}),...(spec.role?{role:role(node)}:{}),...(spec.name?{name:name(node)}:{}),text:text(node),box:(()=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()}; return {text:body,visible,...(absentSpec?{absent}:{}),url:location.href}; })()`;
  const observe = async (step: PlaybookStep, ctx: DriverContext) => evaluate(inspectExpression(step), ctx);
  const ensureTargetFocused = async (step: PlaybookStep, ctx: DriverContext) => {
    const result = await evaluate(`(()=>{const spec=${locator(step)};const nodes=[...document.querySelectorAll('*')];${FIND}const n=nodes.find(x=>matches(x,spec)&&shown(x));if(!n)return false;n.focus();return true})()`, ctx);
    if (result !== true) throw new Error('target element was not found');
  };
  const click = async (step: PlaybookStep, ctx: DriverContext) => {
    const look = () => evaluate(`(()=>{const spec=${locator(step)};const nodes=[...document.querySelectorAll('*')];${FIND}const n=nodes.find(x=>matches(x,spec)&&shown(x));if(!n)return {ok:false,reason:'click target was not found'};n.scrollIntoView({block:'center',inline:'center'});const s=getComputedStyle(n),r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0||r.width<=0||r.height<=0||!hit||(hit!==n&&!n.contains(hit)))return {ok:false,reason:'click target is hidden or covered'+(hit&&hit!==n?' by '+(hit.id?'#'+hit.id:hit.getAttribute('data-el')||name(hit)||hit.tagName).slice(0,60):'')};return {ok:true,x:r.left+r.width/2,y:r.top+r.height/2}})()`, ctx) as Promise<{ ok?: boolean; reason?: string; x?: number; y?: number } | undefined>;
    // A person waits a moment for a button that is still moving into its place; one that stays covered is a fault and says by what.
    const until = Date.now() + CLICK_READY_MS;
    let result = await look();
    while (!result?.ok && Date.now() < until) {
      await sleep(MENU_SETTLE_MS); // wait: the button is still moving into its place
      result = await look();
    }
    if (!result?.ok) throw new Error(result?.reason ?? 'click target is hidden or covered');
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: result.x, y: result.y, button: 'left', clickCount: 1 }, ctx);
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: result.x, y: result.y, button: 'left', clickCount: 1 }, ctx);
    return observe(step, ctx);
  };
  const menu = async (step: PlaybookStep, ctx: DriverContext) => {
    const inspector = ctx.app?.inspectorPort;
    if (!inspector || !Socket) throw new Error('not-measured: main inspector is unavailable for menu action');
    const inspectorList = await request(`http://127.0.0.1:${inspector}/json/list`).catch(error => { throw new Error(`main inspector unreachable: ${error instanceof Error ? error.message : String(error)}`); });
    const inspectorTargets = await inspectorList.json() as Array<Record<string, unknown>>;
    const inspectorTarget = inspectorTargets.find(target => typeof target.webSocketDebuggerUrl === 'string');
    if (!inspectorTarget || typeof inspectorTarget.webSocketDebuggerUrl !== 'string') throw new Error('main inspector has no target');
    const ws = new Socket(inspectorTarget.webSocketDebuggerUrl) as CdpSocket;
    await new Promise<void>((resolveOpen, rejectOpen) => { const timer=setTimeout(()=>rejectOpen(new Error('main inspector connect timed out')),timeoutMs); ws.onopen=()=>{clearTimeout(timer);resolveOpen()}; ws.onerror=()=>{clearTimeout(timer);rejectOpen(new Error('main inspector connect failed'))}; }); // wait: the longest a debugging connection may take before the step is not measured
    let id=0; const result = await new Promise<CdpMessage>((resolveMessage,rejectMessage) => { const n=++id; const timer=setTimeout(()=>rejectMessage(new Error('main inspector evaluate timed out')),timeoutMs); ws.onmessage=event=>{const message=JSON.parse(String(event.data)) as CdpMessage;if(message.id!==n)return;clearTimeout(timer);message.error?rejectMessage(new Error(JSON.stringify(message.error))):resolveMessage(message)}; const expression=`(()=>{const {Menu}=__rq('electron');let hit=null;const walk=items=>{for(const item of items||[]){if(!hit&&item.id===${esc(step.menu??'')})hit=item;walk(item.submenu?.items)}};walk(Menu.getApplicationMenu()?.items);if(!hit?.click)return {hit:null};hit.click();return {hit:hit.id||null}})()`;ws.send(JSON.stringify({id:n,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true,includeCommandLineAPI:true}})); }); // wait: the longest the main program may take to answer
    try { ws.close(); } catch { /* already closed */ }
    if (!((result.result?.result as { value?: { hit?: string | null } } | undefined)?.value?.hit)) throw new Error(`menu item not found: ${step.menu ?? '<empty>'}`);
    await sleep(MENU_SETTLE_MS); return observe(step, ctx); // wait: the menu action draws its result
  };
  const press = async (step: PlaybookStep, ctx: DriverContext) => {
    const keys = Array.isArray(step.keys) ? step.keys : [step.keys ?? ''];
    for (const chord of keys) {
      const parts = String(chord).split('+').map(part => part.trim()).filter(Boolean);
      const modifiers = parts.filter(isModifier);
      const baseKey = parts.filter(part => !isModifier(part)).pop() ?? '';
      let mask = 0;
      for (const modifier of modifiers) { mask |= modifierMask(modifier); await call('Input.dispatchKeyEvent', { type: 'keyDown', key: modifierKey(modifier), code: keyCode(modifierKey(modifier)), modifiers: mask, windowsVirtualKeyCode: virtualKey(modifierKey(modifier)) }, ctx); }
      const keyParams: Record<string, unknown> = { type: 'keyDown', key: baseKey, code: keyCode(baseKey), modifiers: mask, windowsVirtualKeyCode: virtualKey(baseKey) };
      if (baseKey === 'Enter') keyParams.text = '\r';
      await call('Input.dispatchKeyEvent', keyParams, ctx);
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key: baseKey, code: keyCode(baseKey), modifiers: mask, windowsVirtualKeyCode: virtualKey(baseKey) }, ctx);
      for (const modifier of [...modifiers].reverse()) { mask &= ~modifierMask(modifier); await call('Input.dispatchKeyEvent', { type: 'keyUp', key: modifierKey(modifier), code: keyCode(modifierKey(modifier)), modifiers: mask, windowsVirtualKeyCode: virtualKey(modifierKey(modifier)) }, ctx); }
    }
    return observe(step, ctx);
  };
  const driver: PlaybookDriver = {
    name: `app:${options.port}`,
    actions: ['app.open', 'app.close', 'type', 'press', 'menu', 'click', 'wait', 'look', 'shot'],
    async open(ctx) { await connect(ctx); ctx.log(`app driver connected ${base}`); },
    async act(action, step, ctx) {
      ctx.log(`${action} ${step.id}`);
      if (action === 'look') return observe(step, ctx);
      if (action === 'wait') { const deadline=Date.now()+Math.max(0,(step.within_s??10)*1000); let seen:unknown; do { seen=await observe(step,ctx); if(matchesExpectation(step.expect,seen,ctx.input))return seen; await sleep(100); } while(Date.now()<deadline); return seen; } // wait: the step looks again until its own time is over
      if (action === 'type') { await ensureTargetFocused(step,ctx); await call('Input.insertText',{text:step.text??''},ctx); return observe(step,ctx); }
      if (action === 'press') return press(step,ctx);
      if (action === 'menu') return menu(step,ctx);
      if (action === 'click') return click(step,ctx);
      if (action === 'app.open') { await this.open?.(ctx); return observe(step,ctx); }
      if (action === 'app.close') { await this.close?.(ctx); return null; }
      return observe(step,ctx);
    },
    async look(step,ctx) { return observe(step,ctx); },
    async shot(step,ctx) { const result=await call('Page.captureScreenshot',{format:'png'},ctx); const data=result.result?.data as string|undefined; if(!data)throw new Error('CDP returned no screenshot'); const name=`${step.id}.png`; mkdirSync(resolve(ctx.runDir,'shots'),{recursive:true}); writeFileSync(resolve(ctx.runDir,'shots',name),Buffer.from(data,'base64')); return name; },
    async close(ctx) { closeSocket(); ctx.log('app driver closed'); },
  };
  return driver;
}

function isModifier(key: string): boolean { return ['Meta', 'Cmd', 'Command', 'Control', 'Ctrl', 'Alt', 'Option', 'Shift'].includes(key); }
function modifierKey(key: string): string { if (key === 'Cmd' || key === 'Command') return 'Meta'; if (key === 'Ctrl') return 'Control'; if (key === 'Option') return 'Alt'; return key; }
function modifierMask(key: string): number { return ({ Alt: 1, Option: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Command: 4, Shift: 8 } as Record<string, number>)[key] ?? 0; }
function keyCode(key: string): string { return ({ Meta: 'MetaLeft', Control: 'ControlLeft', Alt: 'AltLeft', Shift: 'ShiftLeft', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', Backspace: 'Backspace', Delete: 'Delete', Space: 'Space' } as Record<string, string>)[key] ?? (key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key.length === 1 && /\d/.test(key) ? `Digit${key}` : key); }
function virtualKey(key: string): number | undefined { return ({ Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 } as Record<string, number>)[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : undefined); }
export function createWindowsDriver(): PlaybookDriver { return { name: 'windows-uia', actions: [] }; }
export function createMacDriver(): PlaybookDriver { return { name: 'mac-accessibility', actions: [] }; }
