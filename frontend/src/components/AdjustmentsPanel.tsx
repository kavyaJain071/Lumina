import React from 'react';
import { RotateCcw } from 'lucide-react';
import { BasicAdjustments, DEFAULT_ADJUSTMENTS, Layer } from '../engine/types';

interface AdjustmentsPanelProps {
  layer: Layer | undefined;
  onChangeAdjustments: (patch: Partial<BasicAdjustments>, commitHistory?: boolean) => void;
  onResetAdjustments: () => void;
}

interface SliderDef {
  key: keyof BasicAdjustments;
  label: string;
  min: number;
  max: number;
  step: number;
}

const LIGHT_SLIDERS: SliderDef[] = [
  { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.05 },
  { key: 'brightness', label: 'Brightness', min: -100, max: 100, step: 1 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1 },
  { key: 'gamma', label: 'Gamma', min: 0.2, max: 3, step: 0.05 },
];

const LEVELS_SLIDERS: SliderDef[] = [
  { key: 'levelsBlack', label: 'Black Point', min: 0, max: 200, step: 1 },
  { key: 'levelsMid', label: 'Midtones', min: 0.2, max: 2.5, step: 0.05 },
  { key: 'levelsWhite', label: 'White Point', min: 55, max: 255, step: 1 },
];

const COLOR_SLIDERS: SliderDef[] = [
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1 },
  { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1 },
  { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1 },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1 },
];

export const AdjustmentsPanel: React.FC<AdjustmentsPanelProps> = ({
  layer,
  onChangeAdjustments,
  onResetAdjustments,
}) => {
  if (!layer) {
    return <div style={{ padding: 12, color: '#71717a' }}>Select a layer to adjust.</div>;
  }

  const adj = layer.adjustments ?? DEFAULT_ADJUSTMENTS;

  const renderGroup = (title: string, sliders: SliderDef[]) => (
    <div style={{ marginBottom: 12 }}>
      <div
        style={{
          fontSize: 10,
          fontWeight: 700,
          color: '#71717a',
          textTransform: 'uppercase',
          letterSpacing: 0.6,
          marginBottom: 6,
        }}
      >
        {title}
      </div>
      {sliders.map((s) => (
        <div key={s.key} style={{ marginBottom: 6 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 }}>
            <span style={{ color: '#d4d4d8' }}>{s.label}</span>
            <span style={{ color: '#a1a1aa', fontVariantNumeric: 'tabular-nums' }}>
              {Number(adj[s.key]).toFixed(s.step < 1 ? 2 : 0)}
            </span>
          </div>
          <input
            type="range"
            min={s.min}
            max={s.max}
            step={s.step}
            value={adj[s.key]}
            onChange={(e) => onChangeAdjustments({ [s.key]: Number(e.target.value) }, false)}
            onPointerUp={() => onChangeAdjustments({}, true)}
            style={{ width: '100%' }}
          />
        </div>
      ))}
    </div>
  );

  return (
    <div style={{ padding: 10, overflowY: 'auto', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 11, color: '#93c5fd', fontWeight: 600 }}>
          Target: {layer.name}
        </span>
        <button
          onClick={onResetAdjustments}
          style={{
            background: '#27272a',
            border: '1px solid #3f3f46',
            color: '#e4e4e7',
            borderRadius: 4,
            padding: '3px 7px',
            fontSize: 10,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            cursor: 'pointer',
          }}
        >
          <RotateCcw size={11} /> Reset
        </button>
      </div>

      {renderGroup('Light & Tone', LIGHT_SLIDERS)}
      {renderGroup('Levels', LEVELS_SLIDERS)}
      {renderGroup('Color', COLOR_SLIDERS)}
    </div>
  );
};
