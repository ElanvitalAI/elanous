'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { INSTANT_APPS } from '@/lib/instant-app';

export interface PreviewCommentItem {
  readonly id: string;
  readonly app: string;
  readonly version: string;
  readonly x: number;
  readonly y: number;
  readonly elementName: string;
  readonly text: string;
  readonly author: 'owner' | 'invited';
  readonly createdAt: string;
  readonly earlierVersion?: boolean;
}

export interface CommentClient {
  fetchResponse(path: string, init?: RequestInit): Promise<Response>;
  fetchJson<T>(path: string, init?: RequestInit): Promise<T>;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, Math.round(value * 10_000) / 10_000));

/**
 * Preview-frame comment layer: lives around the preview iframe and never injects into the app page.
 * Saves app, version, relative page coordinates (0..1), and readable element name without storing any page image.
 */
export function CommentLayer({
  client,
  slug,
  version,
  open,
  onClose,
}: {
  client: CommentClient;
  slug: string;
  version: number | string;
  open: boolean;
  onClose?: () => void;
}) {
  const t = useWords();
  const overlayRef = useRef<HTMLDivElement>(null);
  const [comments, setComments] = useState<PreviewCommentItem[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pin, setPin] = useState<{ x: number; y: number } | null>(null);
  const [elementName, setElementName] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saved' | 'error' | 'read-only'>('idle');
  const savingRef = useRef(false);

  const loadComments = useCallback(async () => {
    try {
      const data = await client.fetchJson<{ comments: PreviewCommentItem[] }>(
        `${INSTANT_APPS}/${encodeURIComponent(slug)}/comments`,
      );
      setComments(data.comments);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [client, slug]);

  useEffect(() => {
    if (open) void loadComments();
  }, [open, loadComments]);

  if (!open) return null;

  const placePin = (clientX: number, clientY: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    const x = rect && rect.width > 0 ? clamp01((clientX - rect.left) / rect.width) : 0.5;
    const y = rect && rect.height > 0 ? clamp01((clientY - rect.top) / rect.height) : 0.5;
    setPin({ x, y });
    setSaveState('idle');
  };

  const submit = async () => {
    if (!pin || savingRef.current) return;
    const trimmedText = text.trim();
    const trimmedElement = elementName.trim();
    if (!trimmedText || !trimmedElement) return;
    savingRef.current = true;
    setSaving(true);
    setSaveState('idle');
    try {
      const res = await client.fetchResponse(`${INSTANT_APPS}/${encodeURIComponent(slug)}/comments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          version: String(version),
          x: pin.x,
          y: pin.y,
          elementName: trimmedElement,
          text: trimmedText,
        }),
      });
      if (res.status === 403) {
        setSaveState('read-only');
        return;
      }
      if (!res.ok) {
        setSaveState('error');
        return;
      }
      const created = (await res.json()) as { comment: PreviewCommentItem };
      setComments(prev => (prev ? [created.comment, ...prev] : [created.comment]));
      setText('');
      setElementName('');
      setPin(null);
      setSaveState('saved');
    } catch {
      setSaveState('error');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <div data-elanous-comment-layer className="pointer-events-none absolute inset-0 z-20 flex flex-col justify-between">
      <div
        ref={overlayRef}
        role="region"
        aria-label={t('Tap the preview to place a pin')}
        data-elanous-comment-surface
        onClick={(event) => placePin(event.clientX, event.clientY)}
        className="pointer-events-auto relative min-h-0 flex-1 cursor-crosshair bg-primary/5"
      >
        {(comments ?? []).filter(item => item.version === String(version)).map(item => (
          <span
            key={item.id}
            title={`${item.elementName}: ${item.text}`}
            style={{ left: `${Math.round(item.x * 100)}%`, top: `${Math.round(item.y * 100)}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground shadow"
          >
            {item.elementName}
          </span>
        ))}
        {pin && (
          <span
            data-elanous-comment-pin
            style={{ left: `${Math.round(pin.x * 100)}%`, top: `${Math.round(pin.y * 100)}%` }}
            className="absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-destructive shadow"
          />
        )}
      </div>

      <div className="pointer-events-auto border-t border-border bg-card p-3 text-sm shadow-lg">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {pin ? `${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%` : t('Tap the preview to place a pin')}
          </p>
          {onClose && (
            <button type="button" onClick={onClose} className="h-8 rounded-lg border border-border bg-card px-3 text-[13px] font-medium">
              {t('Cancel')}
            </button>
          )}
        </div>

        {pin && (
          <div className="mt-2 space-y-2">
            <label className="block text-xs font-medium">
              {t('Element name')}
              <input
                type="text"
                aria-label={t('Element name')}
                value={elementName}
                onChange={(event) => setElementName(event.target.value)}
                placeholder="Submit button"
                className="mt-1 h-8 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <label className="block text-xs font-medium">
              {t('Write a comment')}
              <input
                type="text"
                aria-label={t('Write a comment')}
                value={text}
                onChange={(event) => setText(event.target.value)}
                className="mt-1 h-8 w-full rounded-lg border border-border bg-card px-2.5 text-sm"
              />
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button
                type="button"
                disabled={saving || !text.trim() || !elementName.trim()}
                onClick={() => void submit()}
                className="h-8 w-full rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground disabled:opacity-50 sm:w-auto"
              >
                {t(saving ? 'Pinning…' : 'Save comment')}
              </button>
            </div>
          </div>
        )}

        {loadError && <p role="alert" className="mt-2 text-xs text-destructive">{t('Could not load comments.')}</p>}
        {saveState === 'read-only' && <p role="alert" className="mt-2 text-xs text-destructive">{t('Comment access is read-only for this link.')}</p>}
        {saveState === 'error' && <p role="alert" className="mt-2 text-xs text-destructive">{t('Could not save comment. Try again.')}</p>}
        {saveState === 'saved' && <p role="status" className="mt-2 text-xs text-foreground">{t('Comment saved.')}</p>}
      </div>
    </div>
  );
}
