// BOOTH-EDIT-SAMPLE-APP (0.4.17 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3j):
// Flagship enterprise sample app:
//   1. Drop/load booth photo (`project.files:read`)
//   2. Paint mask strokes + one-line edit instruction
//   3. Invoke server-side BYOK image edit proxy (`ai.proxy:higgsfield`, ZERO embedded keys)
//   4. Preview edited image & optional 3D GLB model (`preview:image`, `preview:glb`)
//   5. Save result to project folder (`project.files:write`) & upload to enterprise bucket (`org.bucket:write`)

export type BoothBridgePermission =
  | 'project.files:read'
  | 'project.files:write'
  | 'org.bucket:write'
  | 'ai.proxy:higgsfield'
  | 'preview:image'
  | 'preview:glb';

export const BOOTH_EDIT_DECLARED_PERMISSIONS: readonly BoothBridgePermission[] = [
  'project.files:read',
  'project.files:write',
  'org.bucket:write',
  'ai.proxy:higgsfield',
  'preview:image',
  'preview:glb',
];

export interface MaskBrushStroke {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export interface BoothImageAsset {
  readonly fileName: string;
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  readonly width: number;
  readonly height: number;
  readonly bytesBase64: string;
}

export interface BoothEditProxyRequest {
  readonly operation: 'inpaint' | 'image-to-glb';
  readonly imageBase64: string;
  readonly maskStrokes?: readonly MaskBrushStroke[];
  readonly instruction: string;
}

export interface BoothEditProxyResponse {
  readonly ok: boolean;
  readonly provider: 'higgsfield';
  readonly keySource: 'member-byok';
  readonly outputUrl: string;
  readonly outputBase64: string;
  readonly format: 'image/png' | 'model/gltf-binary';
}

export interface BoothEditCostEstimate {
  readonly currency: 'USD';
  readonly maximumUsd: number | null;
  /** Never present an unknown price as free. */
  readonly label: string;
}

export function estimateBoothEditCost(generateGlb: boolean): BoothEditCostEstimate {
  const maximumUsd = generateGlb ? 0.75 : 0.25;
  return {
    currency: 'USD',
    maximumUsd,
    label: `Brush edit · Estimated maximum $${maximumUsd.toFixed(2)} before running`,
  };
}

export interface BoothDesktopBridge {
  readonly showEditCost?: (estimate: BoothEditCostEstimate) => void | boolean | Promise<void | boolean>;
  readonly readProjectFile: (relativePath: string) => Promise<BoothImageAsset>;
  readonly writeProjectFile: (relativePath: string, bytesBase64: string) => Promise<{ savedPath: string; bytes: number }>;
  readonly snapshotProjectFile?: (relativePath: string) => Promise<string | null>;
  readonly deleteProjectFile?: (relativePath: string) => Promise<void>;
  readonly uploadToOrgBucket: (orgId: string, key: string, bytesBase64: string, contentType: string) => Promise<{ key: string; status: 201 }>;
  readonly invokeAiProxy: (provider: 'higgsfield', request: BoothEditProxyRequest) => Promise<BoothEditProxyResponse>;
}

export interface BoothEditWorkflowResult {
  readonly mode: 'desktop-bridge' | 'pwa-fallback';
  readonly notice: string | null;
  readonly loadedFile: string;
  readonly maskStrokeCount: number;
  readonly editedImage: BoothEditProxyResponse | null;
  readonly glbModel: BoothEditProxyResponse | null;
  readonly savedProjectPath: string | null;
  readonly uploadedBucketKey: string | null;
}

export interface EnterpriseMarketListing {
  readonly pluginId: string;
  readonly version: string;
  readonly orgId: string;
  readonly visibility: 'internal';
  readonly status: 'listed';
  readonly license: string;
  readonly noticeFile: 'NOTICE';
  readonly declaredPermissions: readonly BoothBridgePermission[];
}

/** Validates mask strokes stay inside image bounds and produces a clean serialized mask payload. */
export function buildMaskPayload(
  width: number,
  height: number,
  strokes: readonly MaskBrushStroke[],
): { readonly strokeCount: number; readonly boundingBox: { minX: number; minY: number; maxX: number; maxY: number } } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw new Error('image dimensions must be positive integers');
  if (strokes.length === 0) throw new Error('at least one mask brush stroke is required');
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (const s of strokes) {
    if (![s.x, s.y, s.radius].every(Number.isFinite) || s.radius <= 0
        || s.x < 0 || s.x >= width || s.y < 0 || s.y >= height) throw new Error('brush stroke must be finite and inside the image');
    minX = Math.max(0, Math.min(minX, Math.floor(s.x - s.radius)));
    minY = Math.max(0, Math.min(minY, Math.floor(s.y - s.radius)));
    maxX = Math.min(width, Math.max(maxX, Math.ceil(s.x + s.radius)));
    maxY = Math.min(height, Math.max(maxY, Math.ceil(s.y + s.radius)));
  }
  return {
    strokeCount: strokes.length,
    boundingBox: { minX, minY, maxX, maxY },
  };
}

/** Executes the 5-step booth edit flow via the Desktop permission bridge, or returns a clear PWA fallback notice. */
export async function runBoothEditWorkflow(input: {
  readonly bridge: BoothDesktopBridge | null;
  readonly sourceRelativePath: string;
  readonly strokes: readonly MaskBrushStroke[];
  readonly instruction: string;
  readonly generateGlb: boolean;
  readonly outputRelativePath: string;
  readonly orgId: string;
  readonly bucketKey: string;
}): Promise<BoothEditWorkflowResult> {
  if (input.strokes.length === 0) {
    return {
      mode: input.bridge ? 'desktop-bridge' : 'pwa-fallback',
      notice: 'Nothing was painted.',
      loadedFile: input.sourceRelativePath,
      maskStrokeCount: 0,
      editedImage: null,
      glbModel: null,
      savedProjectPath: null,
      uploadedBucketKey: null,
    };
  }
  const instruction = input.instruction.trim();
  if (!instruction) throw new Error('edit instruction must be non-empty');

  if (!input.bridge) {
    return {
      mode: 'pwa-fallback',
      notice: 'Open in Elanous Desktop for local folder save, drag-and-drop, and enterprise bucket upload.',
      loadedFile: input.sourceRelativePath,
      maskStrokeCount: input.strokes.length,
      editedImage: null,
      glbModel: null,
      savedProjectPath: null,
      uploadedBucketKey: null,
    };
  }

  // The cost is shown before any read, proxy call, or write starts. An unknown price stays explicit.
  const approved = await input.bridge.showEditCost?.(estimateBoothEditCost(input.generateGlb));
  if (approved === false) {
    return {
      mode: 'desktop-bridge', notice: 'Edit declined.', loadedFile: input.sourceRelativePath,
      maskStrokeCount: input.strokes.length, editedImage: null, glbModel: null,
      savedProjectPath: null, uploadedBucketKey: null,
    };
  }

  // 1. Load booth photo from user-selected project folder
  const asset = await input.bridge.readProjectFile(input.sourceRelativePath);

  // 2. Validate brush mask
  const mask = buildMaskPayload(asset.width, asset.height, input.strokes);

  // 3. Server-proxied inpaint using member's own BYOK key (zero keys in app)
  const editedImage = await input.bridge.invokeAiProxy('higgsfield', {
    operation: 'inpaint',
    imageBase64: asset.bytesBase64,
    maskStrokes: input.strokes,
    instruction,
  });
  if (!editedImage.ok || editedImage.keySource !== 'member-byok') {
    throw new Error('proxied booth image edit failed or did not use member BYOK proxy');
  }

  // 4. Optional 3D GLB generation for preview:glb viewer
  let glbModel: BoothEditProxyResponse | null = null;
  if (input.generateGlb) {
    glbModel = await input.bridge.invokeAiProxy('higgsfield', {
      operation: 'image-to-glb',
      imageBase64: editedImage.outputBase64,
      instruction: `Generate 3D booth GLB from edited render: ${instruction}`,
    });
    if (!glbModel.ok) throw new Error('proxied GLB generation failed');
  }

  // 5. Save edited output to project folder & upload to enterprise shared bucket.
  const canRestore = Boolean(input.bridge.snapshotProjectFile && input.bridge.deleteProjectFile);
  const previousOutput = canRestore ? await input.bridge.snapshotProjectFile!(input.outputRelativePath) : undefined;
  let writeStarted = false;
  try {
    writeStarted = true;
    const saved = await input.bridge.writeProjectFile(input.outputRelativePath, editedImage.outputBase64);
    const uploaded = await input.bridge.uploadToOrgBucket(
      input.orgId,
      input.bucketKey,
      editedImage.outputBase64,
      editedImage.format,
    );

    return {
      mode: 'desktop-bridge',
      notice: null,
      loadedFile: asset.fileName,
      maskStrokeCount: mask.strokeCount,
      editedImage,
      glbModel,
      savedProjectPath: saved.savedPath,
      uploadedBucketKey: uploaded.key,
    };
  } catch (error) {
    if (writeStarted && previousOutput !== undefined) {
      try {
        if (previousOutput === null) await input.bridge.deleteProjectFile!(input.outputRelativePath);
        else await input.bridge.writeProjectFile(input.outputRelativePath, previousOutput);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], 'project output restoration failed');
      }
    }
    throw error;
  }
}

/** Builds an enterprise catalog listing record from a loaded plugin manifest (zero hardcoded plugin IDs in core). */
export function createEnterpriseMarketListing(
  orgId: string,
  manifest: { readonly id: string; readonly version: string; readonly license?: string },
): EnterpriseMarketListing {
  return {
    pluginId: manifest.id,
    version: manifest.version,
    orgId,
    visibility: 'internal',
    status: 'listed',
    license: manifest.license ?? 'MIT',
    noticeFile: 'NOTICE',
    declaredPermissions: BOOTH_EDIT_DECLARED_PERMISSIONS,
  };
}

export default {
  runBoothEditWorkflow,
  createEnterpriseMarketListing,
};
