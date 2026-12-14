'use client';

// ED2 canvas editor v0 (ELANOUS-DESIGN.md §3 ED2 · Figma xq2 24:65) — layers · frame preview · property panel.
//
// Pure props: the page owns loading and the save call (`onSave`), so a test can drive real edits without a daemon.
// Every edit goes through apps/desktop/src/design/layer-style-edit.ts — the same function the design store's
// `edit-layer-style` mutation and the SimKit scene use. No external editing engine.
//
// ⛔ Fill takes a theme token first (`tokenRefs.fill`); a raw HEX is written only when «HEX 덮어쓰기» is ticked.
// ⛔ A refused value shows one line and changes nothing (no preview change, no save).
// Saves run one at a time and only the newest board is sent next — a late answer never undoes a newer edit.
// Out of scope here: the «디자인 엘란» chat box under the panel (follow-up).

import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { DESIGN_DEVICES, DESIGN_DEVICE_SPECS, switchDesignDevice, type DesignBoard, type DesignDevice, type DesignFrame, type DesignLayer } from '../../../../../src/design/design-model';
import {
  applyLayerStyleEdit,
  createLatestWinsSaver,
  findDesignLayer,
  layerStyleFieldText,
  parseLayerStyleInput,
  resolveLayerVisual,
  type LatestWinsSaver,
  type LayerStyleProp,
} from '../../../../../src/design/layer-style-edit';

export interface DesignCanvasEditorProps {
  board: DesignBoard;
  frameId: string;
  /** Persist the board. Resolve with the stored board (or nothing). Rejections show «저장 실패». */
  onSave: (board: DesignBoard) => Promise<DesignBoard | void> | DesignBoard | void;
  /** Clock for `updatedAt` on edits (tests pin it). */
  now?: () => string;
}

type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

const FIELDS: ReadonlyArray<{ prop: LayerStyleProp; label: string; placeholder: string }> = [
  { prop: 'fill', label: '채우기', placeholder: '예: --accent' },
  { prop: 'radius', label: '모서리', placeholder: '예: 8' },
  { prop: 'padding', label: '패딩', placeholder: '예: 16 · 24' },
  { prop: 'font', label: '글꼴', placeholder: '예: Pretendard SemiBold 14' },
  { prop: 'variant', label: '변형', placeholder: '예: primary' },
];

const SAVE_LABEL: Record<SaveState, string> = {
  clean: '저장됨',
  dirty: '저장 안 됨',
  saving: '저장 중…',
  saved: '저장됨',
  error: '저장 실패',
};

function firstLayerId(layers: readonly DesignLayer[]): string | null {
  for (const l of layers) {
    if (l.kind !== 'container') return l.id;
    const inner = l.children?.length ? firstLayerId(l.children) : null;
    if (inner) return inner;
  }
  return layers[0]?.id ?? null;
}

export function DesignCanvasEditor({ board: initialBoard, frameId, onSave, now }: DesignCanvasEditorProps) {
  const [board, setBoard] = useState<DesignBoard>(initialBoard);
  const frame: DesignFrame | undefined = board.frames.find((f) => f.id === frameId);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const f = initialBoard.frames.find((x) => x.id === frameId);
    return f ? firstLayerId(f.layers) : null;
  });
  // One refused field at a time; only that field fixing or replacing its value clears it (another field's blur does not).
  const [refusal, setRefusal] = useState<{ readonly prop: LayerStyleProp; readonly reason: string } | null>(null);
  const clearRefusalFor = (prop: LayerStyleProp) => setRefusal((r) => (r && r.prop !== prop ? r : null));
  // null = follow the selected layer (HEX mode when its fill is a stored HEX override); true/false = the person ticked it.
  const [hexChoice, setHexChoice] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('clean');
  const inputs = useRef<Partial<Record<LayerStyleProp, HTMLInputElement | null>>>({});
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const saverRef = useRef<LatestWinsSaver<DesignBoard> | null>(null);
  if (!saverRef.current) {
    saverRef.current = createLatestWinsSaver<DesignBoard>((b) => onSaveRef.current(b), {
      rebasePending: (pending, saved) => {
        const revision = (saved as DesignBoard & { revision?: string }).revision;
        return revision === undefined ? pending : { ...pending, revision };
      },
      onAccepted: (saved) => { setBoard(saved); setSaveState('saved'); },
      onError: () => setSaveState('error'),
    });
  }

  useEffect(() => { setBoard(initialBoard); setSaveState('clean'); setRefusal(null); }, [initialBoard]);

  // Another frame (or a selection that no longer exists in it) → select that frame's first layer.
  const selectedInFrame = frame && selectedId ? findDesignLayer(frame.layers, selectedId) : null;
  useEffect(() => {
    if (frame && !selectedInFrame) { setSelectedId(firstLayerId(frame.layers)); setRefusal(null); setHexChoice(null); }
  }, [frame, selectedInFrame]);

  const layer = selectedInFrame;
  const explicitHex = hexChoice ?? Boolean(layer?.style?.fill);
  const tokenNames = useMemo(() => Object.keys(board.themeTokens).sort(), [board.themeTokens]);

  if (!frame) {
    return (
      <div data-el="design.canvas.missing" role="status" className="p-6 text-sm text-muted-foreground">
        프레임을 찾을 수 없습니다 ({frameId})
      </div>
    );
  }

  const apply = (prop: LayerStyleProp, text: string) => {
    if (!layer) return;
    if (text.trim() === layerStyleFieldText(board, layer, prop) && !(prop === 'fill' && explicitHex !== Boolean(layer.style?.fill))) {
      clearRefusalFor(prop);
      return;
    }
    const parsed = parseLayerStyleInput(board, prop, text, { explicitHex: prop === 'fill' && explicitHex });
    if (!parsed.ok) { setRefusal({ prop, reason: parsed.reason }); return; }
    const applied = applyLayerStyleEdit(board, frame.id, layer.id, parsed.value, now?.() ?? new Date().toISOString());
    if (!applied.ok) { setRefusal({ prop, reason: applied.reason }); return; }
    clearRefusalFor(prop);
    if (prop === 'fill') setHexChoice(null);
    saverRef.current!.noteEdit();
    setBoard(applied.value);
    setSaveState('dirty');
  };

  const switchDevice = (device: DesignDevice) => {
    if (device === board.activeDevice && frame.device === device) return;
    const next = switchDesignDevice(board, device, { updatedAt: now?.() ?? new Date().toISOString() });
    saverRef.current!.noteEdit();
    setBoard(next);
    setSaveState('dirty');
  };

  const submit = (prop: LayerStyleProp) => (e: FormEvent) => {
    e.preventDefault();
    apply(prop, inputs.current[prop]?.value ?? '');
  };

  const save = () => {
    if (refusal) return; // a refused value is on screen: write nothing until it is fixed or replaced
    setSaveState('saving');
    saverRef.current!.request(board);
  };

  return (
    <div data-el="design.canvas.editor" className="grid h-full min-h-[480px] grid-cols-[220px_minmax(0,1fr)_300px] border-t border-border">
      <nav data-el="design.canvas.layers" aria-label="레이어" className="overflow-auto border-r border-border p-3">
        <h2 className="mb-2 text-sm font-semibold">레이어</h2>
        <ul role="tree" className="space-y-0.5 text-sm">
          <LayerTree layers={frame.layers} depth={0} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setRefusal(null); setHexChoice(null); }} />
        </ul>
      </nav>

      <section data-el="design.canvas.stage" aria-label="캔버스" className="flex flex-col items-center gap-4 overflow-auto bg-muted/40 p-8">
        <div role="group" aria-label="Device frame" className="flex gap-2">
          {DESIGN_DEVICES.map((device) => (
            <button key={device} type="button" data-el={`design.canvas.device.${device}`}
              aria-pressed={frame.device === device} onClick={() => switchDevice(device)}
              className="rounded border border-border bg-background px-3 py-1 text-sm aria-pressed:ring-2 aria-pressed:ring-primary">
              {DESIGN_DEVICE_SPECS[device].label}
            </button>
          ))}
        </div>
        <FramePreview board={board} frame={frame} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setRefusal(null); setHexChoice(null); }} />
      </section>

      <aside data-el="design.canvas.props" aria-label="속성" className="space-y-3 overflow-auto border-l border-border p-4">
        <h2 className="text-sm font-semibold" data-el="design.canvas.props.title">
          속성{layer ? ` — ${layer.name}` : ''}
        </h2>
        {layer ? (
          <>
            {FIELDS.map(({ prop, label, placeholder }) => {
              const text = layerStyleFieldText(board, layer, prop);
              return (
                <form key={prop} onSubmit={submit(prop)} className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
                  <label htmlFor={`design-canvas-${prop}`} className="text-xs text-muted-foreground">{label}</label>
                  <input
                    key={`${layer.id}:${prop}:${text}`}
                    id={`design-canvas-${prop}`}
                    data-el={`design.canvas.prop.${prop}`}
                    ref={(el) => { inputs.current[prop] = el; }}
                    defaultValue={text}
                    placeholder={placeholder}
                    list={prop === 'fill' && !explicitHex ? 'design-canvas-tokens' : undefined}
                    onBlur={(e) => apply(prop, e.currentTarget.value)}
                    className="h-8 rounded-md border border-border bg-background px-2 text-sm placeholder:italic placeholder:text-muted-foreground/50"
                  />
                </form>
              );
            })}
            <datalist id="design-canvas-tokens">
              {tokenNames.map((t) => <option key={t} value={t} />)}
            </datalist>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                data-el="design.canvas.prop.fill-hex"
                checked={explicitHex}
                onChange={(e) => setHexChoice(e.currentTarget.checked)}
              />
              채우기 HEX 덮어쓰기 (토큰 대신)
            </label>
            <FillSource board={board} layer={layer} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">레이어를 고르세요.</p>
        )}
        {refusal && (
          <p data-el="design.canvas.refusal" role="alert" className="text-xs text-destructive">{refusal.reason}</p>
        )}
        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            data-el="design.canvas.save"
            onClick={save}
            disabled={refusal !== null || saveState === 'clean' || saveState === 'saved'}
            className="h-8 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            저장
          </button>
          <span data-el="design.canvas.save-status" role="status" className="text-xs text-muted-foreground">{SAVE_LABEL[saveState]}</span>
        </div>
      </aside>
    </div>
  );
}

function FillSource({ board, layer }: { board: DesignBoard; layer: DesignLayer }) {
  const v = resolveLayerVisual(board, layer);
  const text = v.fillSource === 'hex'
    ? `HEX 덮어쓰기 ${v.fill}${v.fillToken ? ` (토큰 ${v.fillToken} 위)` : ''}`
    : v.fillSource === 'token' ? `토큰 ${v.fillToken} = ${v.fill}` : '채우기 없음';
  return <p data-el="design.canvas.fill-source" className="text-xs text-muted-foreground">{text}</p>;
}

function LayerTree({ layers, depth, selectedId, onSelect }: {
  layers: readonly DesignLayer[]; depth: number; selectedId: string | null; onSelect: (id: string) => void;
}) {
  return (
    <>
      {layers.map((l) => (
        <li key={l.id} role="treeitem" aria-selected={l.id === selectedId}>
          <button
            type="button"
            data-el="design.canvas.layer"
            data-layer-id={l.id}
            aria-pressed={l.id === selectedId}
            onClick={() => onSelect(l.id)}
            style={{ paddingLeft: 8 + depth * 12 }}
            className={`w-full rounded-md py-1 pr-2 text-left ${l.id === selectedId ? 'bg-accent font-medium' : 'hover:bg-accent/50'}`}
          >
            {l.name}
          </button>
          {l.children?.length ? (
            <ul role="group">
              <LayerTree layers={l.children} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />
            </ul>
          ) : null}
        </li>
      ))}
    </>
  );
}

function layerCss(board: DesignBoard, layer: DesignLayer): CSSProperties {
  const v = resolveLayerVisual(board, layer);
  return {
    ...(v.fill ? { background: v.fill } : {}),
    ...(v.radius !== null ? { borderRadius: v.radius } : {}),
    ...(v.padding ? { padding: `${v.padding[0]}px ${v.padding[1]}px` } : {}),
    ...(v.fontFamily ? { fontFamily: v.fontFamily } : {}),
    ...(v.fontWeight !== null ? { fontWeight: v.fontWeight } : {}),
    ...(v.fontSize !== null ? { fontSize: v.fontSize } : {}),
  };
}

const PREVIEW_MAX_WIDTH = 560;

function FramePreview({ board, frame, selectedId, onSelect }: {
  board: DesignBoard; frame: DesignFrame; selectedId: string | null; onSelect: (id: string) => void;
}) {
  const scale = Math.min(1, PREVIEW_MAX_WIDTH / frame.width);
  return (
    <div style={{ width: frame.width * scale, height: frame.height * scale }}>
      <div
        data-el="design.canvas.frame"
        data-frame-id={frame.id}
        style={{ width: frame.width, height: frame.height, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        className="overflow-hidden rounded-xl border border-border bg-white text-neutral-900 shadow-sm"
      >
        {frame.layers.map((l) => <PreviewLayer key={l.id} board={board} layer={l} selectedId={selectedId} onSelect={onSelect} />)}
      </div>
    </div>
  );
}

function PreviewLayer({ board, layer, selectedId, onSelect }: {
  board: DesignBoard; layer: DesignLayer; selectedId: string | null; onSelect: (id: string) => void;
}) {
  const selected = layer.id === selectedId;
  let body: ReactNode = null;
  if (layer.children?.length) {
    body = layer.children.map((c) => <PreviewLayer key={c.id} board={board} layer={c} selectedId={selectedId} onSelect={onSelect} />);
  } else if (layer.kind === 'text' || layer.kind === 'button' || layer.kind === 'component') {
    body = layer.name;
  }
  const base = layer.kind === 'container' ? 'flex flex-col gap-3 p-4' : layer.kind === 'button' ? 'flex items-center justify-center p-3 font-medium' : layer.kind === 'input' ? 'h-12 rounded-md border border-neutral-300' : 'p-1';
  return (
    <div
      data-el="design.canvas.preview-layer"
      data-layer-id={layer.id}
      onClick={(e) => { e.stopPropagation(); onSelect(layer.id); }}
      style={layerCss(board, layer)}
      className={`${base} ${selected ? 'outline outline-2 outline-offset-2 outline-sky-500' : ''}`}
    >
      {body}
    </div>
  );
}
