import React from 'react';

interface ColorPanelProps {
  foregroundColor: string;
  recentColors: string[];
  onSelectColor: (hex: string) => void;
}

const SWATCHES = [
  '#ffffff',
  '#d4d4d8',
  '#71717a',
  '#000000',
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
];

export const ColorPanel: React.FC<ColorPanelProps> = ({
  foregroundColor,
  recentColors,
  onSelectColor,
}) => {
  return (
    <div style={{ padding: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <input
          type="color"
          value={foregroundColor}
          onChange={(e) => onSelectColor(e.target.value)}
          style={{ width: 44, height: 36, border: '1px solid #52525b', borderRadius: 4, background: 'none' }}
        />
        <div>
          <div style={{ fontSize: 11, fontWeight: 600 }}>Active Color</div>
          <div style={{ fontSize: 11, color: '#a1a1aa', fontFamily: 'monospace' }}>
            {foregroundColor.toUpperCase()}
          </div>
        </div>
      </div>

      <div style={{ fontSize: 10, color: '#71717a', fontWeight: 700, marginBottom: 6 }}>SWATCHES</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 5, marginBottom: 12 }}>
        {SWATCHES.map((c) => (
          <button
            key={c}
            onClick={() => onSelectColor(c)}
            style={{
              height: 22,
              backgroundColor: c,
              border: foregroundColor.toLowerCase() === c ? '2px solid #fff' : '1px solid #3f3f46',
              borderRadius: 3,
              cursor: 'pointer',
            }}
          />
        ))}
      </div>

      {recentColors.length > 0 && (
        <>
          <div style={{ fontSize: 10, color: '#71717a', fontWeight: 700, marginBottom: 6 }}>RECENT</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {recentColors.map((c, idx) => (
              <button
                key={`${c}-${idx}`}
                onClick={() => onSelectColor(c)}
                style={{
                  width: 22,
                  height: 22,
                  backgroundColor: c,
                  border: '1px solid #3f3f46',
                  borderRadius: 3,
                  cursor: 'pointer',
                }}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
};
