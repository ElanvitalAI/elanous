'use client';

import { useState } from 'react';
import { Button } from './button';

export function OAuthPasteBack({ submit, codeOnly = false }: { submit: (value: string) => Promise<unknown>; codeOnly?: boolean }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <form className="flex flex-col gap-2" onSubmit={async event => {
      event.preventDefault();
      if (busy || !value.trim()) return;
      setBusy(true);
      setError(false);
      const pasted = value.trim();
      setValue('');
      try { await submit(pasted); }
      catch { setError(true); }
      finally { setBusy(false); }
    }}>
      <label className="flex flex-col gap-1 text-sm">
        {codeOnly ? '승인 화면에 표시된 일회용 코드를 붙여넣으세요.'
          : '로그인 후 열린 탭의 주소 전체를 붙여넣으세요. localhost 페이지에 연결할 수 없어도 주소를 복사할 수 있습니다.'}
        <input type="password" value={value} onChange={event => setValue(event.target.value)}
          className="rounded border bg-background p-2" autoComplete="off" spellCheck={false} />
      </label>
      <Button type="submit" variant="outline" disabled={busy || !value.trim()}>
        {busy ? '확인 중…' : '로그인 완료'}
      </Button>
      {error && <p role="alert">현재 로그인 시도의 {codeOnly ? '코드를' : '주소를'} 확인해 주세요. 만료됐다면 다시 시작하세요.</p>}
    </form>
  );
}
