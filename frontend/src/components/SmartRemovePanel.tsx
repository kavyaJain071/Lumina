import React from 'react';
import {
  Sparkles,
  Eye,
  EyeOff,
  RefreshCw,
  Trash2,
  Columns2,
  XCircle,
  AlertTriangle,
  Wand2,
  Check,
} from 'lucide-react';
import { MaskValidation } from '../engine/smartRemove';
import { AiEditOperation, BrushSettings, DocumentTab, InpaintMode, SmartRemoveStage, ToolId } from '../engine/types';

interface SmartRemovePanelProps {
  guidedControls?: React.ReactNode;
  doc: DocumentTab;
  activeTool?: ToolId;
  brush?: BrushSettings;
  showMaskOverlay?: boolean;
  hasOriginalAiMask?: boolean;
  smartRemoveStage?: SmartRemoveStage;
  isRefiningEdit?: boolean;
  inpaintMode: InpaintMode;
  dilation: number;
  feather: number;
  includeShadow: boolean;
  variantCount: number;
  segmentationConfidence: number | null;
  segmentationMethod: string;
  maskValidation: MaskValidation | null;
  isProcessing: boolean;
  progressPct: number;
  progressStage: string;
  errorMsg: string | null;
  onSelectTool?: (tool: ToolId) => void;
  onChangeBrush?: (patch: Partial<BrushSettings>) => void;
  onToggleMaskOverlay?: () => void;
  onFeatherSelection?: (radius: number) => void;
  onResetToAiMask?: () => void;
  onRetryLastAction?: () => void;
  onChangeMode: (m: InpaintMode) => void;
  onChangeDilation: (v: number) => void;
  onChangeFeather: (v: number) => void;
  onChangeIncludeShadow: (v: boolean) => void;
  onChangeVariantCount: (v: number) => void;
  onMorphSelection: (delta: number) => void;
  onCleanupSelection: () => void;
  onInvertSelection: () => void;
  onClearSelection?: () => void;
  onRunRemove: () => void;
  onCancelRemove: () => void;
  onToggleOperation: (opId: string) => void;
  onSelectVariant: (opId: string, variantIdx: number) => void;
  onRegenerateOperation: (opId: string) => void;
  onRefineMaskFromOp: (opId: string) => void;
  onDeleteOperation: (opId: string) => void;
  onToggleBeforeAfter: () => void;
}

export const SmartRemovePanel: React.FC<SmartRemovePanelProps> = (props) => {
  const {
    doc,
    inpaintMode,
    dilation,
    feather,
    includeShadow,
    variantCount,
    segmentationConfidence,
    segmentationMethod,
    maskValidation,
    isProcessing,
    progressPct,
    progressStage,
    errorMsg,
  } = props;

  const aiOps: AiEditOperation[] = (doc.aiOperations ?? []).filter((op) => !op.conversational);
  const controlsRef = React.useRef<HTMLDivElement>(null);

  return (
    <div className="lumina-smart-remove" style={{ padding: 10, overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Smart Remove Controls */}
      <div ref={controlsRef} style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <span style={{ fontWeight: 700, fontSize: 11, color: '#93c5fd', display: 'flex', alignItems: 'center', gap: 5 }}>
            <Sparkles size={13} /> SMART REMOVE
          </span>
          {segmentationConfidence !== null && (
            <span style={{ fontSize: 10, color: '#a1a1aa' }}>
              Conf: {Math.round(segmentationConfidence * 100)}%
            </span>
          )}
        </div>

        <div style={{ fontSize: 10, color: '#a1a1aa', marginBottom: 8 }}>
          {props.guidedControls ?? '1. Click or scribble on an object with Smart Remove (R). 2. Refine mask. 3. Click Remove.'}
        </div>

        {/* Mask Validation & Area */}
        {maskValidation && (
          <div
            style={{
              padding: '5px 7px',
              borderRadius: 4,
              marginBottom: 8,
              backgroundColor: !maskValidation.valid
                ? 'rgba(239,68,68,0.14)'
                : maskValidation.warning
                  ? 'rgba(245,158,11,0.14)'
                  : 'rgba(59,130,246,0.12)',
              border: `1px solid ${
                !maskValidation.valid ? '#ef4444' : maskValidation.warning ? '#f59e0b' : '#3b82f6'
              }`,
              fontSize: 10,
              color: '#e4e4e7',
            }}
          >
            <div>
              Mask Area: <strong>{maskValidation.areaPercent}%</strong> ({segmentationMethod})
            </div>
            {(maskValidation.error || maskValidation.warning) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 3, color: '#fbbf24' }}>
                <AlertTriangle size={11} />
                <span>{maskValidation.error || maskValidation.warning}</span>
              </div>
            )}
          </div>
        )}

        {/* Mask Preparation Sliders */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span>Dilation (Grow/Shrink)</span>
            <span>{dilation}px</span>
          </div>
          <input
            type="range"
            min={-10}
            max={20}
            value={dilation}
            onChange={(e) => props.onChangeDilation(Number(e.target.value))}
          />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span>Edge Feather</span>
            <span>{feather}px</span>
          </div>
          <input
            type="range"
            min={0}
            max={20}
            value={feather}
            onChange={(e) => props.onChangeFeather(Number(e.target.value))}
          />

          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={includeShadow}
              onChange={(e) => props.onChangeIncludeShadow(e.target.checked)}
            />
            Include adjacent cast shadows
          </label>
        </div>

        {/* Quick Mask Refinement Tools (Brush Add/Subtract + Morphology) */}
        <div style={{ marginBottom: 8, padding: 6, backgroundColor: '#1b1b20', borderRadius: 5, border: '1px solid #2e2e36' }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: '#a1a1aa', marginBottom: 5, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>BOUNDARY REFINEMENT</span>
            {props.onToggleMaskOverlay && (
              <button
                type="button"
                style={{
                  ...miniBtn,
                  borderColor: props.showMaskOverlay ? '#3b82f6' : '#3f3f46',
                  color: props.showMaskOverlay ? '#93c5fd' : '#a1a1aa',
                }}
                onClick={props.onToggleMaskOverlay}
                disabled={!doc.selection}
              >
                {props.showMaskOverlay ? 'Hide Overlay' : 'Show Overlay'}
              </button>
            )}
          </div>

          {props.onSelectTool && (
            <div style={{ display: 'flex', gap: 4, marginBottom: 6 }}>
              <button
                type="button"
                onClick={() => props.onSelectTool?.(props.activeTool === 'selection-brush-add' ? 'smart-remove' : 'selection-brush-add')}
                style={{
                  ...miniBtn,
                  flex: 1,
                  borderColor: props.activeTool === 'selection-brush-add' ? '#3b82f6' : '#3f3f46',
                  backgroundColor: props.activeTool === 'selection-brush-add' ? 'rgba(59,130,246,0.22)' : '#27272a',
                  color: props.activeTool === 'selection-brush-add' ? '#93c5fd' : '#d4d4d8',
                }}
              >
                + Paint Add
              </button>
              <button
                type="button"
                onClick={() => props.onSelectTool?.(props.activeTool === 'selection-brush-sub' ? 'smart-remove' : 'selection-brush-sub')}
                style={{
                  ...miniBtn,
                  flex: 1,
                  borderColor: props.activeTool === 'selection-brush-sub' ? '#ef4444' : '#3f3f46',
                  backgroundColor: props.activeTool === 'selection-brush-sub' ? 'rgba(239,68,68,0.2)' : '#27272a',
                  color: props.activeTool === 'selection-brush-sub' ? '#fca5a5' : '#d4d4d8',
                }}
              >
                - Paint Subtract
              </button>
            </div>
          )}

          {(props.activeTool === 'selection-brush-add' || props.activeTool === 'selection-brush-sub') && props.brush && props.onChangeBrush && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#a1a1aa' }}>
                <span>Brush Size</span>
                <span>{props.brush.size}px</span>
              </div>
              <input
                type="range"
                min={2}
                max={120}
                value={props.brush.size}
                onChange={(e) => props.onChangeBrush?.({ size: Number(e.target.value) })}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#a1a1aa' }}>
                <span>Brush Hardness</span>
                <span>{props.brush.hardness}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={props.brush.hardness}
                onChange={(e) => props.onChangeBrush?.({ hardness: Number(e.target.value) })}
              />
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <button style={miniBtn} onClick={() => props.onMorphSelection(2)} disabled={!doc.selection}>
              Grow +2
            </button>
            <button style={miniBtn} onClick={() => props.onMorphSelection(-2)} disabled={!doc.selection}>
              Shrink -2
            </button>
            {props.onFeatherSelection && (
              <button style={miniBtn} onClick={() => props.onFeatherSelection?.(2)} disabled={!doc.selection}>
                Feather +2
              </button>
            )}
            <button style={miniBtn} onClick={props.onCleanupSelection} disabled={!doc.selection}>
              Smooth
            </button>
            <button style={miniBtn} onClick={props.onInvertSelection} disabled={!doc.selection}>
              Invert
            </button>
            {props.onResetToAiMask && (
              <button style={miniBtn} onClick={props.onResetToAiMask} disabled={!props.hasOriginalAiMask}>
                Reset AI
              </button>
            )}
            {props.onClearSelection && (
              <button style={miniBtn} onClick={props.onClearSelection} disabled={!doc.selection && !props.isRefiningEdit}>
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Engine Mode & Variants */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
          <label style={{ flex: 1, fontSize: 10, color: '#a1a1aa' }}>
            Mode
            <select
              value={inpaintMode}
              onChange={(e) => props.onChangeMode(e.target.value as InpaintMode)}
              style={selectStyle}
            >
              <option value="fast">Fast (LaMa CPU)</option>
              <option value="balanced">Balanced</option>
              <option value="quality">Quality (HQ Diffusion)</option>
            </select>
          </label>
          <label style={{ width: 72, fontSize: 10, color: '#a1a1aa' }}>
            Variants
            <select
              value={variantCount}
              onChange={(e) => props.onChangeVariantCount(Number(e.target.value))}
              style={selectStyle}
            >
              <option value={1}>1</option>
              <option value={3}>3</option>
            </select>
          </label>
        </div>

        {errorMsg && (
          <div style={{ fontSize: 10, color: '#f87171', marginBottom: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span>{errorMsg}</span>
            {props.onRetryLastAction && (
              <button type="button" style={miniBtn} onClick={props.onRetryLastAction}>
                Retry
              </button>
            )}
          </div>
        )}

        {/* Progress / Remove / Cancel */}
        {isProcessing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 10, color: '#93c5fd', display: 'flex', justifyContent: 'space-between' }}>
              <span>{progressStage || props.smartRemoveStage || 'Processing...'}</span>
              <span>{progressPct > 0 ? `${progressPct}%` : 'Active'}</span>
            </div>
            <div style={{ height: 5, backgroundColor: '#18181b', borderRadius: 3, overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.max(15, progressPct)}%`,
                  height: '100%',
                  backgroundColor: '#3b82f6',
                  transition: 'width 0.25s',
                }}
              />
            </div>
            <button
              onClick={props.onCancelRemove}
              style={{ ...primaryBtn, backgroundColor: '#7f1d1d', borderColor: '#ef4444' }}
            >
              <XCircle size={13} /> Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={props.onRunRemove}
            disabled={!doc.selection?.active || Boolean(props.guidedControls)}
            style={{
              ...primaryBtn,
              opacity: doc.selection?.active ? 1 : 0.45,
            }}
          >
            <Wand2 size={13} /> {props.isRefiningEdit ? 'Update Smart Remove' : 'Remove Selected Object'}
          </button>
        )}
      </div>

      {/* Transparent AI Edit Cards */}
      <div style={{ fontSize: 10, fontWeight: 700, color: '#71717a', letterSpacing: 0.6 }}>
        AI EDIT CARDS ({aiOps.length})
      </div>

      {aiOps.length === 0 && (
        <div style={{ fontSize: 11, color: '#71717a', padding: '12px 4px', textAlign: 'center' }}>
          No AI edits yet. Select an object and click Remove to generate a non-destructive AI Edit Card.
        </div>
      )}

      {[...aiOps].reverse().map((op) => (
        <div
          key={op.id}
          data-testid="ai-edit-card"
          style={{
            ...cardStyle,
            borderColor: op.enabled ? '#3b82f6' : '#3f3f46',
            opacity: op.enabled ? 1 : 0.7,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 11, color: '#e4e4e7' }}>
              {op.operationName} · {op.status.toUpperCase()}
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                style={iconBtn}
                onClick={() => props.onToggleOperation(op.id)}
                disabled={isProcessing}
                title={op.enabled ? 'Disable Edit' : 'Enable Edit'}
              >
                {op.enabled ? <Eye size={12} color="#60a5fa" /> : <EyeOff size={12} />}
              </button>
              <button
                style={iconBtn}
                onClick={props.onToggleBeforeAfter}
                title="Before / After Split"
              >
                <Columns2 size={12} />
              </button>
              <button
                style={iconBtn}
                onClick={() => props.onRegenerateOperation(op.id)}
                disabled={isProcessing}
                title="Regenerate"
              >
                <RefreshCw size={12} />
              </button>
              <button
                style={iconBtn}
                onClick={() => props.onDeleteOperation(op.id)}
                disabled={isProcessing}
                title="Delete Edit"
              >
                <Trash2 size={12} color="#f87171" />
              </button>
            </div>
          </div>

          {/* Mask Preview + Metadata */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
            <img
              src={op.maskPreviewUrl}
              alt="Mask Preview"
              style={{
                width: 48,
                height: 48,
                objectFit: 'contain',
                backgroundColor: '#09090b',
                border: '1px solid #3f3f46',
                borderRadius: 4,
                flexShrink: 0,
              }}
            />
            <div style={{ fontSize: 10, color: '#a1a1aa', lineHeight: 1.45 }}>
              <div>
                <strong>Region:</strong> {op.region.x},{op.region.y} ({op.resolutionProcessed})
              </div>
              <div>
                <strong>Area:</strong> {op.maskAreaPercent}% · <strong>Mode:</strong> {op.processingMode}
              </div>
              <div>
                <strong>Model:</strong> {op.inpaintingModel}
              </div>
              <div>
                <strong>Seg:</strong> {op.segmentationMethod}
              </div>
            </div>
          </div>

          <div style={{ fontSize: 10, color: '#71717a', lineHeight: 1.45, marginBottom: 8 }}>
            <div>
              <strong>Params:</strong> Dilation {op.parameters.dilation}px, Feather {op.parameters.feather}px,
              Shadow {op.parameters.includeShadow ? 'Yes' : 'No'}
            </div>
            <div>
              <strong>Seed:</strong> {op.seed} · <strong>Time:</strong> {op.processingTimeMs}ms ·{' '}
              <strong>Generative:</strong> {op.isGenerative ? 'Yes' : 'No'}
            </div>
            <div>
              <strong>AI Footprint:</strong> {op.aiFootprintEstimate}
            </div>
            <div>
              <strong>Timestamp:</strong> {new Date(op.createdAt).toLocaleTimeString()}
            </div>
          </div>

          {/* Variant Carousel */}
          {op.variants.length > 1 && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ fontSize: 10, color: '#a1a1aa', marginBottom: 4 }}>Variants:</div>
              <div style={{ display: 'flex', gap: 4 }}>
                {op.variants.map((v, idx) => {
                  const selected = idx === op.activeVariantIndex;
                  return (
                    <button
                      key={v.id}
                      onClick={() => props.onSelectVariant(op.id, idx)}
                      style={{
                        ...miniBtn,
                        flex: 1,
                        borderColor: selected ? '#3b82f6' : '#3f3f46',
                        backgroundColor: selected ? 'rgba(59,130,246,0.2)' : '#27272a',
                        color: selected ? '#93c5fd' : '#d4d4d8',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 3,
                      }}
                    >
                      {selected && <Check size={10} />}
                      {v.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              style={{ ...miniBtn, flex: 1 }}
              disabled={isProcessing}
              onClick={() => {
                props.onRefineMaskFromOp(op.id);
                controlsRef.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
              }}
            >
              Load / Refine Mask
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

const cardStyle: React.CSSProperties = {
  backgroundColor: '#232328',
  border: '1px solid #303036',
  borderRadius: 6,
  padding: 9,
};

const selectStyle: React.CSSProperties = {
  width: '100%',
  marginTop: 2,
  backgroundColor: '#18181b',
  color: '#e4e4e7',
  border: '1px solid #3f3f46',
  borderRadius: 4,
  padding: '4px 6px',
  fontSize: 11,
};

const primaryBtn: React.CSSProperties = {
  width: '100%',
  backgroundColor: '#2563eb',
  border: '1px solid #3b82f6',
  color: '#ffffff',
  borderRadius: 4,
  padding: '6px 10px',
  fontSize: 11,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  cursor: 'pointer',
};

const miniBtn: React.CSSProperties = {
  backgroundColor: '#27272a',
  border: '1px solid #3f3f46',
  color: '#d4d4d8',
  borderRadius: 4,
  padding: '3px 7px',
  fontSize: 10,
  cursor: 'pointer',
};

const iconBtn: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: '#a1a1aa',
  cursor: 'pointer',
  padding: 2,
};
