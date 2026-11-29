import React from 'react';
import {
  MousePointer2,
  Move,
  Square,
  Circle,
  Lasso,
  Pentagon,
  Wand2,
  Paintbrush,
  Eraser,
  ScanEye,
  Crop,
  Pipette,
  Hand,
  ZoomIn,
  ArrowLeftRight,
  Sparkles,
} from 'lucide-react';
import { ToolId } from '../engine/types';

interface LeftToolbarProps {
  activeTool: ToolId;
  onSelectTool: (tool: ToolId) => void;
  foregroundColor: string;
  backgroundColor: string;
  onChangeForeground: (color: string) => void;
  onChangeBackground: (color: string) => void;
  onSwapColors: () => void;
  onResetColors: () => void;
}

const TOOLS: { id: ToolId; label: string; shortcut: string; icon: React.ReactNode }[] = [
  { id: 'none', label: 'No Tool (Pointer)', shortcut: 'Esc', icon: <MousePointer2 size={16} /> },
  { id: 'move', label: 'Move Tool', shortcut: 'V', icon: <Move size={16} /> },
  { id: 'marquee-rect', label: 'Rectangular Marquee', shortcut: 'M', icon: <Square size={16} /> },
  { id: 'marquee-ellipse', label: 'Elliptical Marquee', shortcut: 'Shift+M', icon: <Circle size={16} /> },
  { id: 'lasso', label: 'Lasso Tool', shortcut: 'L', icon: <Lasso size={16} /> },
  { id: 'polygonal-lasso', label: 'Polygonal Lasso', shortcut: 'Shift+L', icon: <Pentagon size={16} /> },
  { id: 'magic-wand', label: 'Magic Wand', shortcut: 'W', icon: <Wand2 size={16} /> },
  { id: 'smart-remove', label: 'Smart Remove (AI)', shortcut: 'R', icon: <Sparkles size={16} /> },
  { id: 'brush', label: 'Brush Tool', shortcut: 'B', icon: <Paintbrush size={16} /> },
  { id: 'eraser', label: 'Eraser Tool', shortcut: 'E', icon: <Eraser size={16} /> },
  { id: 'mask-brush', label: 'Mask Brush (Paint on Mask)', shortcut: 'K', icon: <ScanEye size={16} /> },
  { id: 'crop', label: 'Crop Tool', shortcut: 'C', icon: <Crop size={16} /> },
  { id: 'eyedropper', label: 'Eyedropper', shortcut: 'I', icon: <Pipette size={16} /> },
  { id: 'hand', label: 'Hand Tool (Pan)', shortcut: 'H', icon: <Hand size={16} /> },
  { id: 'zoom', label: 'Zoom Tool', shortcut: 'Z', icon: <ZoomIn size={16} /> },
];

export const LeftToolbar: React.FC<LeftToolbarProps> = ({
  activeTool,
  onSelectTool,
  foregroundColor,
  backgroundColor,
  onChangeForeground,
  onChangeBackground,
  onSwapColors,
  onResetColors,
}) => {
  return (
    <aside
      style={{
        width: 44,
        backgroundColor: '#202024',
        borderRight: '1px solid #303036',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        paddingTop: 8,
        paddingBottom: 10,
        justifyContent: 'space-between',
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, width: '100%', alignItems: 'center' }}>
        {TOOLS.map((t) => {
          const active = activeTool === t.id;
          return (
            <button
              key={t.id}
              title={`${t.label} (${t.shortcut})`}
              onClick={() => onSelectTool(t.id)}
              style={{
                width: 32,
                height: 32,
                borderRadius: 5,
                border: active ? '1px solid #3b82f6' : '1px solid transparent',
                backgroundColor: active ? 'rgba(59,130,246,0.2)' : 'transparent',
                color: active ? '#60a5fa' : '#a1a1aa',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              {t.icon}
            </button>
          );
        })}
      </div>

      {/* Foreground / Background color swatches */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
        <div style={{ position: 'relative', width: 30, height: 30 }}>
          <input
            type="color"
            title="Background Color"
            value={backgroundColor}
            onChange={(e) => onChangeBackground(e.target.value)}
            style={{
              position: 'absolute',
              right: 0,
              bottom: 0,
              width: 18,
              height: 18,
              padding: 0,
              border: '1px solid #52525b',
              borderRadius: 3,
              cursor: 'pointer',
              background: 'none',
            }}
          />
          <input
            type="color"
            title="Foreground Color"
            value={foregroundColor}
            onChange={(e) => onChangeForeground(e.target.value)}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: 20,
              height: 20,
              padding: 0,
              border: '1px solid #e4e4e7',
              borderRadius: 3,
              cursor: 'pointer',
              background: 'none',
            }}
          />
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            title="Swap Colors (X)"
            onClick={onSwapColors}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#a1a1aa',
              cursor: 'pointer',
              padding: 2,
            }}
          >
            <ArrowLeftRight size={12} />
          </button>
          <button
            title="Reset Black/White (D)"
            onClick={onResetColors}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#a1a1aa',
              cursor: 'pointer',
              fontSize: 9,
              fontWeight: 700,
              padding: 2,
            }}
          >
            D
          </button>
        </div>
      </div>
    </aside>
  );
};
