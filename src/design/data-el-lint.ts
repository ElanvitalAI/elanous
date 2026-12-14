/**
 * §12b ① 이름 붙이기 (ELANOUS-DESIGN.md) — data-el 안정 id lint.
 * 누락(데스크톱 영역·대화형 레이어에 dataEl 없음)·중복(보드 내 dataEl 재사용)을 보고하고 유효한 입력은 통과시킨다.
 */
import type { DesignBoard, DesignLayer, DesignFrame } from './design-model.js';

export interface DataElViolation {
  readonly kind: 'missing' | 'duplicate';
  readonly path: string;
  readonly dataEl?: string;
  readonly message: string;
}

/** 대화형 레이어는 data-el 로 식별되어야 한다(§12b ① lint 로 새 컴포넌트 id 강제). */
const INTERACTIVE_KINDS: readonly DesignLayer['kind'][] = ['button', 'input', 'component'];

function visitLayers(layers: readonly DesignLayer[], path: string, visit: (layer: DesignLayer, layerPath: string) => void): void {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    const layerPath = `${path}.layers[${i}]`;
    visit(layer, layerPath);
    if (layer.children?.length) visitLayers(layer.children, `${layerPath}.children`, visit);
  }
}

/** dataEl 는 보드 전체에서 고유해야 한다(탐침·고르기·계약 diff 가 id 로 조준). */
export function lintDataElBoard(board: DesignBoard): DataElViolation[] {
  const violations: DataElViolation[] = [];
  const seen = new Map<string, string>(); // dataEl -> 최초 등장 경로

  const visit = (frame: DesignFrame) => {
    visitLayers(frame.layers, `frames[${frame.id}]`, (layer, layerPath) => {
      const requiresId = INTERACTIVE_KINDS.includes(layer.kind)
        || (frame.device === 'desktop' && layer.kind === 'container');
      if (layer.dataEl === undefined || (frame.device === 'desktop' && layer.dataEl.trim() === '')) {
        if (requiresId) {
          violations.push({
            kind: 'missing',
            path: layerPath,
            message: `${layerPath}: layer (kind=${layer.kind}) is missing data-el`,
          });
        }
        return;
      }
      const firstPath = seen.get(layer.dataEl);
      if (firstPath !== undefined) {
        violations.push({
          kind: 'duplicate',
          path: layerPath,
          dataEl: layer.dataEl,
          message: `${layerPath}: duplicate data-el "${layer.dataEl}" (first seen at ${firstPath})`,
        });
      } else {
        seen.set(layer.dataEl, layerPath);
      }
    });
  };
  for (const frame of board.frames) visit(frame);
  return violations;
}
