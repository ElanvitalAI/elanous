'use client';
// SC1 «공유용 캡처»(beta) — 지금 화면을 연결 줄·내부 주소·토큰을 가린 뒤 PNG 로 데몬에 올린다(티저·현장·보고용).
// 가림 규칙·이중 방어는 `lib/share-capture.ts` 머리말. 이 버튼 자체(`data-share-capture-ui`)도 사진에서 뺀다.
import { useState } from 'react';
import { Camera } from 'lucide-react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { useWords } from '@/lib/screen-words';
import { captureScreenToPng, shareLiterals } from '@/lib/share-capture';

export function ShareCaptureButton() {
  const t = useWords();
  const { config } = useDaemon();
  const [busy, setBusy] = useState(false);

  const capture = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const literals = shareLiterals({ pageHost: window.location.host, baseUrl: config.baseUrl, token: config.token });
      const shot = await captureScreenToPng(literals);
      const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/v1/captures`, {
        method: 'POST',
        headers: { 'content-type': 'image/png', ...(config.token ? { authorization: `Bearer ${config.token}` } : {}) },
        body: shot.blob,
      });
      if (!res.ok) throw new Error(res.status === 401 ? 'auth' : `http-${res.status}`);
      const body = (await res.json()) as { id: string };
      debugLog('pwa.share-capture.uploaded', { hits: shot.hits, width: shot.width, height: shot.height });
      toast.success(t('Picture of this screen saved. Hidden in it: {count}', { count: shot.hits }), { description: t('It is captures/{name} on the computer that runs Elanous. Look at it once more before you share it.', { name: `${body.id}.png` }) });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      debugLog('pwa.share-capture.failed', { reason });
      toast.error(t(reason === 'auth' ? 'The picture was not saved. Connect this device under Settings first.' : 'This screen could not be pictured yet. Try another browser.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      data-share-capture-ui
      onClick={() => { void capture(); }}
      disabled={busy}
      aria-label={t('Picture of this screen')}
      title={t('Picture of this screen, with addresses and keys hidden')}
      className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
    >
      <Camera className="h-4 w-4" />
    </button>
  );
}
