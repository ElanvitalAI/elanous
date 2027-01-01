import { surfaceForwards } from './daemon-config';

type AuthRequiredDetail = { path: string };

const EVENT_NAME = 'elanous:auth-required';
let reportedPath: string | null = null;
let dismissed = false;
/** The connect gate asked and this device is connected: one address that says «no» is then that address's own matter. */
let connected = false;
export function setDeviceConnected(yes: boolean): void { connected = yes; }

// bare 핸들 호스트에서 서버가 «넘긴다» 고 전달한 경로(surfaceForwards)만 401 이 «기기 연결» 카드를 띄운다.
// 그 밖의 401 은 «이 호스트가 그 경로를 안 넘김» 이다(채팅 쌍 401 은 그대로 드러남).

export function reportAuthRequired(path: string): void {
  if (typeof window === 'undefined' || reportedPath !== null) return;
  if (!surfaceForwards(path)) return;
  reportedPath = path;
  window.dispatchEvent(new CustomEvent<AuthRequiredDetail>(EVENT_NAME, { detail: { path } }));
}

export function onAuthRequired(cb: (detail: AuthRequiredDetail) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const target = window;
  const listener = (event: Event): void => { if (!connected) cb((event as CustomEvent<AuthRequiredDetail>).detail); };
  target.addEventListener(EVENT_NAME, listener);
  // The first 401 may precede the shell mount, but a dismissed notice must not return.
  if (reportedPath !== null && !dismissed && !connected) cb({ path: reportedPath });
  return () => target.removeEventListener(EVENT_NAME, listener);
}

/** Has any request been answered 401 (this device is not connected)? The chat's connect card reads it. */
export function authRequiredNow(): boolean {
  return reportedPath !== null;
}

/** Should this device be told how to connect? Never while it is connected. */
export function connectAsked(): boolean { return reportedPath !== null && !connected; }

/** Subscribe to the first 401 regardless of the banner's dismissal (the chat card is not dismissible). */
export function onAuthRequiredEvent(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (): void => cb();
  window.addEventListener(EVENT_NAME, listener);
  return () => window.removeEventListener(EVENT_NAME, listener);
}

/** A fresh connection (token pasted or claimed): the next 401 is news again (token expiry later in the session). */
export function clearAuthRequired(): void {
  reportedPath = null;
  dismissed = false;
}

export function dismissAuthRequired(): void {
  dismissed = true;
}

export function resetAuthRequiredForTests(): void {
  reportedPath = null;
  dismissed = false;
  connected = false;
}
