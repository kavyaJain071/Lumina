export type ToolId =
  | 'none'
  | 'move'
  | 'marquee-rect'
  | 'marquee-ellipse'
  | 'lasso'
  | 'polygonal-lasso'
  | 'magic-wand'
  | 'smart-remove'
  | 'selection-brush-add'
  | 'selection-brush-sub'
  | 'brush'
  | 'eraser'
  | 'mask-brush'
  | 'text'
  | 'crop'
  | 'eyedropper'
  | 'hand'
  | 'zoom';

export type SelectionMode = 'replace' | 'add' | 'subtract' | 'intersect';

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'color-dodge'
  | 'color-burn'
  | 'linear-dodge'
  | 'linear-burn'
  | 'darken'
  | 'lighten'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'soft-light', label: 'Soft Light' },
  { value: 'hard-light', label: 'Hard Light' },
  { value: 'color-dodge', label: 'Color Dodge' },
  { value: 'color-burn', label: 'Color Burn' },
  { value: 'linear-dodge', label: 'Linear Dodge (Add)' },
  { value: 'linear-burn', label: 'Linear Burn' },
  { value: 'darken', label: 'Darken' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'difference', label: 'Difference' },
  { value: 'exclusion', label: 'Exclusion' },
  { value: 'hue', label: 'Hue' },
  { value: 'saturation', label: 'Saturation' },
  { value: 'color', label: 'Color' },
  { value: 'luminosity', label: 'Luminosity' },
];

export interface BasicAdjustments {
  brightness: number; // -100 to 100
  contrast: number; // -100 to 100
  exposure: number; // -2.0 to 2.0
  highlights: number; // -100 to 100
  shadows: number; // -100 to 100
  saturation: number; // -100 to 100
  vibrance: number; // -100 to 100
  temperature: number; // -100 to 100
  tint: number; // -100 to 100
  hue: number; // -180 to 180
  gamma: number; // 0.2 to 3.0 (default 1.0)
  levelsBlack: number; // 0 to 250
  levelsMid: number; // 0.1 to 3.0 (default 1.0)
  levelsWhite: number; // 5 to 255
}

export const DEFAULT_ADJUSTMENTS: BasicAdjustments = {
  brightness: 0,
  contrast: 0,
  exposure: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  temperature: 0,
  tint: 0,
  hue: 0,
  gamma: 1,
  levelsBlack: 0,
  levelsMid: 1,
  levelsWhite: 255,
};

export interface LayerMask {
  enabled: boolean;
  inverted: boolean;
  showOverlay: boolean;
  density: number; // 0 to 100
  feather: number; // 0 to 40
  canvas: HTMLCanvasElement;
}

export type LayerType = 'raster' | 'adjustment' | 'group' | 'text';

export interface TextLayerData {
  content: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  underline?: boolean;
  align: 'left' | 'center' | 'right';
  color: string;
  lineHeight: number;
  letterSpacing: number;
  strokeColor?: string;
  strokeWidth?: number;
  shadowBlur?: number;
  shadowColor?: string;
  backgroundColor?: string;
}

export interface Layer {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0 to 100
  fill: number; // 0 to 100
  blendMode: BlendMode;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number; // degrees
  scaleX?: number;
  scaleY?: number;
  flipX?: boolean;
  flipY?: boolean;
  canvas?: HTMLCanvasElement;
  text?: TextLayerData;
  adjustments: BasicAdjustments;
  mask?: LayerMask;
  parentId: string | null;
  expanded?: boolean;
  clippingMask?: boolean;
  thumbnailUrl?: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface SelectionState {
  active: boolean;
  mask: Uint8Array; // width * height, 0..255
  width: number;
  height: number;
  bounds: { x: number; y: number; width: number; height: number };
  feather: number;
}

export interface BrushSettings {
  size: number; // 1 to 300
  hardness: number; // 0 to 100
  opacity: number; // 1 to 100
  flow: number; // 1 to 100
  color: string; // hex
}

export interface HistorySnapshot {
  width: number;
  height: number;
  layers: Layer[];
  activeLayerId: string;
  selection: SelectionState | null;
  aiOperations?: AiEditOperation[];
}

export interface HistoryEntry {
  id: string;
  label: string;
  timestamp: number;
  snapshot: HistorySnapshot;
}

export type InpaintMode = 'fast' | 'balanced' | 'quality';

export type SmartRemoveStage =
  | 'idle'
  | 'waiting_for_input'
  | 'analyzing_image'
  | 'detecting_object'
  | 'generating_selection'
  | 'selection_ready'
  | 'refining_selection'
  | 'preparing_removal'
  | 'removing_object'
  | 'reconstructing_background'
  | 'applying_result'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type SpatialTarget =
  | 'left_half'
  | 'right_half'
  | 'top_half'
  | 'bottom_half'
  | 'center'
  | 'top_left'
  | 'top_right'
  | 'bottom_left'
  | 'bottom_right'
  | 'left_third'
  | 'center_third'
  | 'right_third'
  | 'top_third'
  | 'middle_third'
  | 'bottom_third';

export type SemanticTarget =
  | 'sky'
  | 'subject'
  | 'background'
  | 'person'
  | 'face'
  | 'foreground';

export type GlobalTarget = 'entire_image' | 'current_layer' | 'current_selection';

export type RegionSpec =
  | { type: 'tonal'; target: 'shadows' | 'highlights' }
  | { type: 'global'; target: GlobalTarget }
  | { type: 'spatial'; target: SpatialTarget }
  | { type: 'semantic'; target: SemanticTarget; plural?: boolean; instance?: number }
  /** Anything named in words, such as "red car". Found by the AI service. */
  | { type: 'object'; query: string; plural?: boolean; instance?: number }
  | { type: 'combined'; op: 'intersect' | 'union' | 'exclude'; left: RegionSpec; right: RegionSpec };

export type LightDirection =
  | 'top_left'
  | 'top_right'
  | 'bottom_left'
  | 'bottom_right'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right'
  | 'center';

export interface DirectionalLightParams {
  direction: LightDirection;
  intensity: number; // -1.0 to 1.0 (typically 0.1 to 0.8)
  softness: number; // 0.1 to 1.0
  warmth: number; // -100 to 100
  falloff: number; // 0.2 to 2.0
}

export interface LocalEffectParams {
  blur?: number; // 0 to 25 px
  sharpen?: number; // 0 to 100
  vignette?: number; // -100 to 100 (negative = dark edges)
  rain?: number; // 0 to 100 (parametric rain streaks + overcast atmosphere)
}

export type ExecutionClassification = 'parametric' | 'ai-assisted' | 'generative' | 'hybrid';

export interface ConversationalSubOperation {
  id: string;
  operationType: string;
  label: string;
  regionLabel: string;
  regionSpec: RegionSpec;
  maskData: Uint8Array;
  maskPreviewUrl: string;
  maskAreaPercent: number;
  segmentationMethod: string;
  executionType: ExecutionClassification;
  adjustments: Partial<BasicAdjustments>;
  lighting?: DirectionalLightParams;
  effects?: LocalEffectParams;
  enabled: boolean;
  intensityScale: number;
  modelUsed?: string;
}

export interface ConversationalEditMetadata {
  rawCommand: string;
  interpretedSummary: string;
  operationType: string;
  regionLabel: string;
  regionSpec: RegionSpec;
  executionType: ExecutionClassification;
  adjustments: Partial<BasicAdjustments>;
  lighting?: DirectionalLightParams;
  effects?: LocalEffectParams;
  presetName?: string;
  intensityScale: number; // 0.1 to 2.0, default 1.0
  pixelGeneration: 'None' | 'AI-Generated';
  modelUsed?: string;
  parserSource?: 'slm' | 'rule-based-fallback';
  slmModelId?: string;
  isPreview?: boolean;
  subOperations?: ConversationalSubOperation[];
}

export interface AiInpaintVariant {
  id: string;
  seed: number;
  patchCanvas: HTMLCanvasElement;
  label: string;
}

export interface AiEditOperation {
  id: string;
  kind:
    | 'smart-remove' | 'background-removal' | 'object-removal' | 'relight'
    | 'replace' | 'add' | 'restyle' | 'upscale' | 'custom';
  /** Strength of a restyle, 0 to 1. Other edits are fully applied. */
  opacity?: number;
  operationName: string;
  prompt?: string;
  enabled: boolean;
  targetLayerId: string;
  region: { x: number; y: number; width: number; height: number };
  maskData: Uint8Array;
  maskPreviewUrl: string;
  maskAreaPercent: number;
  segmentationMethod: string;
  confidence?: number;
  inpaintingModel: string;
  processingMode: InpaintMode;
  parameters: {
    dilation: number;
    feather: number;
    includeShadow: boolean;
  };
  seed: number;
  processingTimeMs: number;
  resolutionProcessed: string;
  isGenerative: boolean;
  aiFootprintEstimate: string;
  status: 'completed' | 'failed' | 'cancelled';
  variants: AiInpaintVariant[];
  activeVariantIndex: number;
  createdAt: number;
  conversational?: ConversationalEditMetadata;
}

export interface DocumentTab {
  id: string;
  projectId?: string;
  name: string;
  width: number;
  height: number;
  layers: Layer[];
  activeLayerId: string;
  selection: SelectionState | null;
  aiOperations?: AiEditOperation[];
  history: HistoryEntry[];
  historyIndex: number;
  zoom: number;
  panX: number;
  panY: number;
  showGrid: boolean;
  showRulers: boolean;
  snapToGrid: boolean;
  beforeAfter: boolean;
  beforeAfterSplit: number; // 0 to 100 (%)
  dirty: boolean;
}
