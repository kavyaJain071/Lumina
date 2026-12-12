import React, { useState } from 'react';
import {
  Sparkles,
  Check,
  X,
  Eye,
  EyeOff,
  Trash2,
  Columns2,
  Sliders,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { AiBillingMode, ProviderStatusResponse } from '../engine/slmClient';
import { VisualContext } from '../engine/visualContext';
import {
  AiEditOperation,
  BasicAdjustments,
  DirectionalLightParams,
  DocumentTab,
  LocalEffectParams,
} from '../engine/types';

interface ConversationalPanelProps {
  doc: DocumentTab;
  providerStatus?: ProviderStatusResponse | null;
  onChangeProviderMode?: (mode: AiBillingMode) => void;
  visualContext?: VisualContext | null;
  onToggleOperation: (opId: string) => void;
  onToggleSubOperation?: (opId: string, subId: string) => void;
  onUpdateOpIntensity: (opId: string, scale: number) => void;
  onUpdateOpParam?: (opId: string, paramKey: string, value: number, subId?: string) => void;
  onLoadMaskFromOp: (opId: string, subId?: string) => void;
  maskRefinement: { opId: string; subLabel?: string; canApply: boolean } | null;
  onMorphRefinement: (delta: number) => void;
  onCancelRefinement: () => void;
  onApplyRefinement: () => void;
  onDeleteOperation: (opId: string) => void;
  onToggleBeforeAfter: () => void;
}

const PARAM_META: Record<string, { label: string; min: number; max: number; step: number }> = {
  exposure: { label: 'Exposure', min: -2, max: 2, step: 0.05 },
  brightness: { label: 'Brightness', min: -100, max: 100, step: 1 },
  contrast: { label: 'Contrast', min: -100, max: 100, step: 1 },
  highlights: { label: 'Highlights', min: -100, max: 100, step: 1 },
  shadows: { label: 'Shadows', min: -100, max: 100, step: 1 },
  temperature: { label: 'Temperature', min: -100, max: 100, step: 1 },
  tint: { label: 'Tint', min: -100, max: 100, step: 1 },
  saturation: { label: 'Saturation', min: -100, max: 100, step: 1 },
  vibrance: { label: 'Vibrance', min: -100, max: 100, step: 1 },
  sharpen: { label: 'Sharpen', min: 0, max: 100, step: 1 },
  blur: { label: 'Blur', min: 0, max: 30, step: 0.5 },
  vignette: { label: 'Vignette', min: -100, max: 100, step: 1 },
  rain: { label: 'Rain', min: 0, max: 100, step: 1 },
  lightIntensity: { label: 'Light Intensity', min: 0, max: 1, step: 0.05 },
};

export const ConversationalPanel: React.FC<ConversationalPanelProps> = ({
  doc,
  providerStatus,
  onChangeProviderMode,
  visualContext,
  onToggleOperation,
  onToggleSubOperation,
  onUpdateOpIntensity,
  onUpdateOpParam,
  onLoadMaskFromOp,
  maskRefinement,
  onMorphRefinement,
  onCancelRefinement,
  onApplyRefinement,
  onDeleteOperation,
  onToggleBeforeAfter,
}) => {
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  const allOps = doc.aiOperations ?? [];
  const committedConvOps = allOps.filter(
    (o) => o.conversational && !o.conversational.isPreview
  );

  const toggleExpand = (id: string) => {
    setExpandedCards((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const renderParamSliders = (
    opId: string,
    adjustments?: Partial<BasicAdjustments>,
    effects?: LocalEffectParams,
    lighting?: DirectionalLightParams,
    subId?: string
  ) => {
    const entries: Array<{ key: string; value: number }> = [];
    if (adjustments) {
      for (const [k, v] of Object.entries(adjustments)) {
        if (typeof v === 'number' && PARAM_META[k] && v !== 0) {
          entries.push({ key: k, value: v });
        }
      }
    }
    if (effects) {
      for (const k of ['blur', 'sharpen', 'vignette', 'rain'] as const) {
        const v = effects[k];
        if (typeof v === 'number' && v !== 0) entries.push({ key: k, value: v });
      }
    }
    if (lighting && typeof lighting.intensity === 'number' && lighting.intensity !== 0) {
      entries.push({ key: 'lightIntensity', value: lighting.intensity });
    }
    if (entries.length === 0) return null;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 5, marginBottom: 4 }}>
        {entries.map(({ key, value }) => {
          const meta = PARAM_META[key];
          return (
            <div key={key}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: '#d4d4d8' }}>
                <span>{meta.label}</span>
                <span>{meta.step < 1 ? value.toFixed(2) : Math.round(value)}</span>
              </div>
              <input
                type="range"
                min={meta.min}
                max={meta.max}
                step={meta.step}
                value={value}
                onChange={(e) => onUpdateOpParam?.(opId, key, Number(e.target.value), subId)}
                style={{ width: '100%' }}
              />
            </div>
          );
        })}
      </div>
    );
  };

  const renderSubOperations = (op: AiEditOperation) => {
    const subs = op.conversational?.subOperations;
    if (!subs || subs.length === 0) return null;
    const isExpanded = expandedCards[op.id] ?? true;

    return (
      <div style={{ marginTop: 6, marginBottom: 6, borderTop: '1px solid #303036', paddingTop: 5 }}>
        <button
          type="button"
          onClick={() => toggleExpand(op.id)}
          style={{
            background: 'none',
            border: 'none',
            color: '#93c5fd',
            fontSize: 10,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            cursor: 'pointer',
            padding: 0,
            marginBottom: isExpanded ? 5 : 0,
          }}
        >
          {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          Coordinated Operations ({subs.length})
        </button>

        {isExpanded && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {subs.map((sub) => (
              <div
                key={sub.id}
                data-testid="conversational-sub-op"
                style={{
                  backgroundColor: '#18181b',
                  border: `1px solid ${sub.enabled ? '#3f3f46' : '#27272a'}`,
                  borderRadius: 4,
                  padding: '5px 6px',
                  opacity: sub.enabled ? 1 : 0.55,
                  fontSize: 9.5,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                  <span style={{ fontWeight: 600, color: '#e4e4e7' }}>{sub.label}</span>
                  <div style={{ display: 'flex', gap: 3 }}>
                    <button
                      type="button"
                      style={iconBtn}
                      onClick={() => onLoadMaskFromOp(op.id, sub.id)}
                      title="Inspect / Refine Sub-Mask"
                    >
                      Mask
                    </button>
                    {onToggleSubOperation && (
                      <button
                        type="button"
                        style={iconBtn}
                        onClick={() => onToggleSubOperation(op.id, sub.id)}
                        title={sub.enabled ? 'Disable Operation' : 'Enable Operation'}
                      >
                        {sub.enabled ? <Eye size={11} color="#60a5fa" /> : <EyeOff size={11} />}
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ color: '#a1a1aa' }}>
                  Target: {sub.regionLabel} ({sub.maskAreaPercent}%) · {sub.executionType}
                </div>
                {sub.modelUsed && <div style={{ color: '#71717a' }}>Model: {sub.modelUsed}</div>}
                {renderParamSliders(op.id, sub.adjustments, sub.effects, sub.lighting, sub.id)}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="lumina-conversational" style={{ padding: 10, overflowY: 'auto', height: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
      {/* Photo summary and AI privacy mode */}
      <div style={cardStyle}>
        {visualContext && (
          <div
            data-testid="visual-context-summary"
            style={{
              fontSize: 9.5,
              color: '#a1a1aa',
              backgroundColor: '#18181b',
              border: '1px solid #2e2e36',
              borderRadius: 4,
              padding: '4px 6px',
              marginBottom: 6,
            }}
          >
            <strong style={{ color: '#93c5fd' }}>Scene:</strong> {visualContext.scene_summary}
          </div>
        )}
        {providerStatus && (
          <div
            data-testid="provider-quota-bar"
            style={{
              fontSize: 9.5,
              color: '#a1a1aa',
              backgroundColor: '#18181b',
              border: '1px solid #2e2e36',
              borderRadius: 4,
              padding: '4px 6px',
              marginBottom: 6,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span>
              Last: <strong style={{ color: '#e4e4e7' }}>{providerStatus.lastExecution.executionScope}</strong> (
              {providerStatus.lastExecution.provider})
            </span>
            {onChangeProviderMode && (
              <select
                value={providerStatus.mode}
                onChange={(e) => onChangeProviderMode(e.target.value as AiBillingMode)}
                style={{
                  background: '#27272a',
                  color: '#e4e4e7',
                  border: '1px solid #3f3f46',
                  borderRadius: 3,
                  padding: '1px 4px',
                  fontSize: 9.5,
                }}
                title="AI Privacy & Billing Mode"
              >
                <option value="local_only">Local Only</option>
                <option value="free_cloud">Free Cloud</option>
                <option value="advanced_cloud">Advanced Cloud (Trial)</option>
              </select>
            )}
          </div>
        )}

      </div>

      {/* Committed Conversational Edit Cards */}
      <div style={{ fontSize: 10, fontWeight: 700, color: '#71717a', letterSpacing: 0.6 }}>
        CONVERSATIONAL EDIT CARDS ({committedConvOps.length})
      </div>

      {committedConvOps.length === 0 && (
        <div style={{ fontSize: 11, color: '#71717a', padding: '10px 4px', textAlign: 'center' }}>
          Ask for a change above. All edits are non-destructive.
        </div>
      )}

      {[...committedConvOps].reverse().map((op) => (
        <div
          key={op.id}
          data-testid="conversational-edit-card"
          style={{
            ...cardStyle,
            borderColor: op.enabled ? '#3b82f6' : '#3f3f46',
            opacity: op.enabled ? 1 : 0.7,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontWeight: 700, fontSize: 11, color: '#e4e4e7' }}>
              {op.operationName}
            </span>
            <div className="lumina-edit-card-actions" style={{ display: 'flex', gap: 4 }}>
              <button
                style={iconBtn}
                onClick={() => onToggleOperation(op.id)}
                title={op.enabled ? 'Disable Edit' : 'Enable Edit'}
              >
                {op.enabled ? <Eye size={12} color="#60a5fa" /> : <EyeOff size={12} />}
              </button>
              <button style={iconBtn} onClick={onToggleBeforeAfter} title="Before / After Split">
                <Columns2 size={12} />
              </button>
              <button style={iconBtn} onClick={() => onDeleteOperation(op.id)} title="Delete Edit">
                <Trash2 size={12} color="#f87171" />
              </button>
            </div>
          </div>

          {op.conversational && (
            <>
              <div style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
                <img
                  src={op.maskPreviewUrl}
                  alt="Region Mask"
                  style={{
                    width: 44,
                    height: 44,
                    objectFit: 'contain',
                    backgroundColor: '#09090b',
                    border: '1px solid #3f3f46',
                    borderRadius: 4,
                    flexShrink: 0,
                  }}
                />
                <div style={{ fontSize: 10, color: '#a1a1aa', lineHeight: 1.4 }}>
                  <div style={{ color: '#e4e4e7' }}>&ldquo;{op.conversational.rawCommand}&rdquo;</div>
                  <div>
                    <strong>Target:</strong> {op.conversational.regionLabel}
                  </div>
                  <div>
                    <strong>Execution:</strong> {op.conversational.executionType} · <strong>Pixel Gen:</strong>{' '}
                    {op.conversational.pixelGeneration}
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 10, color: '#71717a', lineHeight: 1.4, marginBottom: 4 }}>
                <div>
                  <strong>Interpreted:</strong> {op.conversational.interpretedSummary}
                </div>
                <div>
                  <strong>Parser:</strong>{' '}
                  {op.conversational.parserSource === 'slm'
                    ? `SLM (${op.conversational.slmModelId || 'local'})`
                    : 'Deterministic Rule Planner'}
                </div>
              </div>

              {renderSubOperations(op)}
              {(!op.conversational.subOperations || op.conversational.subOperations.length === 0) &&
                renderParamSliders(
                  op.id,
                  op.conversational.adjustments,
                  op.conversational.effects,
                  op.conversational.lighting
                )}

              <div style={{ marginBottom: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#a1a1aa' }}>
                  <span>Intensity</span>
                  <span>{Math.round(op.conversational.intensityScale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={200}
                  value={Math.round(op.conversational.intensityScale * 100)}
                  onChange={(e) => onUpdateOpIntensity(op.id, Number(e.target.value) / 100)}
                  style={{ width: '100%' }}
                />
              </div>

              <button style={{ ...miniBtn, width: '100%' }} onClick={() => onLoadMaskFromOp(op.id)}>
                Load / Refine Region Mask
              </button>
              {maskRefinement?.opId === op.id && (
                <div aria-label="Relight mask refinement" role="group" className="lumina-relight-refinement">
                  {maskRefinement.subLabel && <span>{maskRefinement.subLabel}</span>}
                  <div>
                    <button type="button" style={miniBtn} onClick={() => onMorphRefinement(2)}>Grow +2</button>
                    <button type="button" style={miniBtn} onClick={() => onMorphRefinement(-2)}>Shrink -2</button>
                  </div>
                  <div>
                    <button type="button" style={miniBtn} onClick={onCancelRefinement}>Cancel</button>
                    <button type="button" style={miniBtn} onClick={onApplyRefinement} disabled={!maskRefinement.canApply}>
                      Update Relight Mask
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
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

const primaryBtn: React.CSSProperties = {
  backgroundColor: '#2563eb',
  border: '1px solid #3b82f6',
  color: '#ffffff',
  borderRadius: 4,
  padding: '5px 8px',
  fontSize: 11,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 5,
  cursor: 'pointer',
};

const iconActionBtn: React.CSSProperties = {
  backgroundColor: '#2563eb',
  border: '1px solid #3b82f6',
  color: '#ffffff',
  borderRadius: 4,
  padding: '0 10px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const chipBtn: React.CSSProperties = {
  backgroundColor: '#18181b',
  border: '1px solid #3f3f46',
  color: '#d4d4d8',
  borderRadius: 10,
  padding: '2px 7px',
  fontSize: 9.5,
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
