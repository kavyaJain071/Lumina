import React from 'react';
import {
  FilePlus,
  FolderOpen,
  Save,
  Download,
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Grid,
  Ruler,
  Magnet,
  Columns2,
  Expand,
  FlipHorizontal,
  FlipVertical,
  RotateCw,
  Check,
  X,
} from 'lucide-react';
import { BrushSettings, DocumentTab, SelectionMode, ToolId } from '../engine/types';

interface TopBarProps {
  doc: DocumentTab | null;
  activeTool: ToolId;
  selectionMode: SelectionMode;
  onChangeSelectionMode: (m: SelectionMode) => void;
  selectionFeather: number;
  onChangeSelectionFeather: (v: number) => void;
  wandTolerance: number;
  onChangeWandTolerance: (v: number) => void;
  wandContiguous: boolean;
  onChangeWandContiguous: (v: boolean) => void;
  brush: BrushSettings;
  onChangeBrush: (patch: Partial<BrushSettings>) => void;
  cropAspect: string;
  onChangeCropAspect: (aspect: string) => void;
  hasPendingCrop: boolean;
  onApplyCrop: () => void;
  onCancelCrop: () => void;
  onNewDoc: () => void;
  onOpenImage: () => void;
  onOpenProjects: () => void;
  onSaveProject: () => void;
  onExport: (format: 'image/png' | 'image/jpeg' | 'image/webp') => void;
  onExportDisclosure?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitScreen: () => void;
  onActualSize: () => void;
  onResetView: () => void;
  onToggleGrid: () => void;
  onToggleRulers: () => void;
  onToggleSnap: () => void;
  onToggleBeforeAfter: () => void;
  onToggleFullscreen: () => void;
  onSelectAll: () => void;
  onDeselect: () => void;
  onInvertSelection: () => void;
  onFlipLayer: (axis: 'h' | 'v') => void;
  onRotateLayer90: () => void;
  autosaveStatus: string;
}

const btnStyle: React.CSSProperties = {
  background: '#27272a',
  border: '1px solid #3f3f46',
  color: '#e4e4e7',
  borderRadius: 4,
  padding: '4px 8px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  cursor: 'pointer',
  fontSize: 11,
};

const iconBtnStyle = (active = false): React.CSSProperties => ({
  background: active ? 'rgba(59,130,246,0.22)' : 'transparent',
  border: active ? '1px solid #3b82f6' : '1px solid transparent',
  color: active ? '#60a5fa' : '#a1a1aa',
  borderRadius: 4,
  padding: '4px 6px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
});

export const TopBar: React.FC<TopBarProps> = (props) => {
  const {
    doc,
    activeTool,
    selectionMode,
    onChangeSelectionMode,
    selectionFeather,
    onChangeSelectionFeather,
    wandTolerance,
    onChangeWandTolerance,
    wandContiguous,
    onChangeWandContiguous,
    brush,
    onChangeBrush,
    cropAspect,
    onChangeCropAspect,
    hasPendingCrop,
    onApplyCrop,
    onCancelCrop,
    autosaveStatus,
  } = props;

  const isSelectionTool = [
    'marquee-rect',
    'marquee-ellipse',
    'lasso',
    'polygonal-lasso',
    'magic-wand',
    'smart-remove',
  ].includes(activeTool);

  const isBrushTool = ['brush', 'eraser', 'mask-brush'].includes(activeTool);

  return (
    <header style={{ backgroundColor: '#202024', borderBottom: '1px solid #303036', flexShrink: 0 }}>
      {/* Main Menu / Action Bar */}
      <div
        className="lumina-topbar-row"
        style={{
          minHeight: 38,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '4px 10px',
          borderBottom: '1px solid #2a2a30',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontWeight: 700, fontSize: 13, color: '#60a5fa', marginRight: 8, letterSpacing: 0.3 }}>
            LUMINA STUDIO
          </span>
          <button style={btnStyle} onClick={props.onNewDoc} title="New Canvas (Ctrl+N)">
            <FilePlus size={13} /> New
          </button>
          <button className="lumina-primary-action" style={btnStyle} onClick={props.onOpenImage} title="Open Image or Lumina Project">
            <FolderOpen size={13} /> Open File
          </button>
          <button style={btnStyle} onClick={props.onOpenProjects} title="Open Session Projects">
            Projects
          </button>
          <button style={btnStyle} onClick={props.onSaveProject} disabled={!doc} title="Save Project (Ctrl+S)">
            <Save size={13} /> Save
          </button>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            <button className="lumina-primary-action" style={btnStyle} onClick={() => props.onExport('image/png')} disabled={!doc} title="Export PNG">
              <Download size={13} /> PNG
            </button>
            <button style={btnStyle} onClick={() => props.onExport('image/jpeg')} disabled={!doc} title="Export JPEG">
              JPG
            </button>
            <button style={btnStyle} onClick={() => props.onExport('image/webp')} disabled={!doc} title="Export WebP">
              WebP
            </button>
            {props.onExportDisclosure && (
              <button style={btnStyle} onClick={props.onExportDisclosure} disabled={!doc} title="Export Optional AI Disclosure JSON">
                AI Log
              </button>
            )}
          </div>
          {autosaveStatus && (
            <span style={{ fontSize: 10, color: '#71717a', marginLeft: 6 }}>{autosaveStatus}</span>
          )}
        </div>

        {/* Center Undo/Redo + View */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            style={iconBtnStyle(false)}
            onClick={props.onUndo}
            disabled={!doc || doc.historyIndex <= 0}
            title="Undo (Ctrl+Z)"
          >
            <Undo2 size={15} />
          </button>
          <button
            style={iconBtnStyle(false)}
            onClick={props.onRedo}
            disabled={!doc || doc.historyIndex >= doc.history.length - 1}
            title="Redo (Ctrl+Shift+Z)"
          >
            <Redo2 size={15} />
          </button>

          <div style={{ width: 1, height: 18, backgroundColor: '#3f3f46', margin: '0 4px' }} />

          <button style={iconBtnStyle(false)} onClick={props.onZoomOut} disabled={!doc} title="Zoom Out (Ctrl+-)">
            <ZoomOut size={15} />
          </button>
          <span
            data-testid="zoom-percentage"
            style={{ minWidth: 42, textAlign: 'center', fontSize: 11, color: '#d4d4d8', fontVariantNumeric: 'tabular-nums' }}
          >
            {doc ? `${Math.round(doc.zoom * 100)}%` : '100%'}
          </span>
          <button style={iconBtnStyle(false)} onClick={props.onZoomIn} disabled={!doc} title="Zoom In (Ctrl++)">
            <ZoomIn size={15} />
          </button>
          <button style={iconBtnStyle(false)} onClick={props.onFitScreen} disabled={!doc} title="Fit to Screen (Ctrl+0)">
            <Maximize2 size={14} />
          </button>
          <button
            style={{ ...btnStyle, padding: '2px 6px', fontSize: 10 }}
            onClick={props.onActualSize}
            disabled={!doc}
            title="Actual Size 100% (Ctrl+1)"
          >
            100%
          </button>
          <button
            style={{ ...btnStyle, padding: '2px 6px', fontSize: 10 }}
            onClick={props.onResetView}
            disabled={!doc}
            title="Reset View"
          >
            Reset
          </button>

          <div style={{ width: 1, height: 18, backgroundColor: '#3f3f46', margin: '0 4px' }} />

          <button
            style={iconBtnStyle(doc?.showRulers)}
            onClick={props.onToggleRulers}
            disabled={!doc}
            title="Toggle Rulers (Ctrl+R)"
          >
            <Ruler size={15} />
          </button>
          <button
            style={iconBtnStyle(doc?.showGrid)}
            onClick={props.onToggleGrid}
            disabled={!doc}
            title="Toggle Grid (Ctrl+')"
          >
            <Grid size={15} />
          </button>
          <button
            style={iconBtnStyle(doc?.snapToGrid)}
            onClick={props.onToggleSnap}
            disabled={!doc}
            title="Snap to Grid"
          >
            <Magnet size={15} />
          </button>
          <button
            style={iconBtnStyle(doc?.beforeAfter)}
            onClick={props.onToggleBeforeAfter}
            disabled={!doc}
            title="Before / After Split Preview (\)"
          >
            <Columns2 size={15} />
          </button>
          <button style={iconBtnStyle(false)} onClick={props.onToggleFullscreen} title="Fullscreen">
            <Expand size={14} />
          </button>
        </div>
      </div>

      {/* Contextual Tool Options Bar */}
      <div
        className="lumina-tool-options"
        style={{
          height: 32,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '0 12px',
          backgroundColor: '#1c1c20',
          fontSize: 11,
          color: '#a1a1aa',
        }}
      >
        <span style={{ color: '#e4e4e7', fontWeight: 600, textTransform: 'uppercase', fontSize: 10 }}>
          {activeTool.replace('-', ' ')}
        </span>
        <div style={{ width: 1, height: 16, backgroundColor: '#3f3f46' }} />

        {isSelectionTool && (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Mode:
              <select
                value={selectionMode}
                onChange={(e) => onChangeSelectionMode(e.target.value as SelectionMode)}
                style={{
                  background: '#27272a',
                  color: '#e4e4e7',
                  border: '1px solid #3f3f46',
                  borderRadius: 3,
                  padding: '2px 5px',
                  fontSize: 11,
                }}
              >
                <option value="replace">New</option>
                <option value="add">Add (+)</option>
                <option value="subtract">Subtract (-)</option>
                <option value="intersect">Intersect (∩)</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Feather: {selectionFeather}px
              <input
                type="range"
                min={0}
                max={40}
                value={selectionFeather}
                onChange={(e) => onChangeSelectionFeather(Number(e.target.value))}
                style={{ width: 70 }}
              />
            </label>
            {activeTool === 'magic-wand' && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  Tolerance: {wandTolerance}
                  <input
                    type="range"
                    min={1}
                    max={120}
                    value={wandTolerance}
                    onChange={(e) => onChangeWandTolerance(Number(e.target.value))}
                    style={{ width: 70 }}
                  />
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={wandContiguous}
                    onChange={(e) => onChangeWandContiguous(e.target.checked)}
                  />
                  Contiguous
                </label>
              </>
            )}
            <button style={btnStyle} onClick={props.onSelectAll} disabled={!doc}>
              Select All
            </button>
            <button style={btnStyle} onClick={props.onInvertSelection} disabled={!doc?.selection}>
              Invert
            </button>
            <button style={btnStyle} onClick={props.onDeselect} disabled={!doc?.selection}>
              Deselect
            </button>
          </>
        )}

        {isBrushTool && (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Size: {brush.size}px
              <input
                type="range"
                min={1}
                max={200}
                value={brush.size}
                onChange={(e) => onChangeBrush({ size: Number(e.target.value) })}
                style={{ width: 80 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Hardness: {brush.hardness}%
              <input
                type="range"
                min={0}
                max={100}
                value={brush.hardness}
                onChange={(e) => onChangeBrush({ hardness: Number(e.target.value) })}
                style={{ width: 70 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Opacity: {brush.opacity}%
              <input
                type="range"
                min={1}
                max={100}
                value={brush.opacity}
                onChange={(e) => onChangeBrush({ opacity: Number(e.target.value) })}
                style={{ width: 70 }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Flow: {brush.flow}%
              <input
                type="range"
                min={1}
                max={100}
                value={brush.flow}
                onChange={(e) => onChangeBrush({ flow: Number(e.target.value) })}
                style={{ width: 70 }}
              />
            </label>
            {activeTool === 'mask-brush' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span>Mask Paint:</span>
                <button
                  style={{ ...btnStyle, background: '#ffffff', color: '#000000' }}
                  onClick={() => onChangeBrush({ color: '#ffffff' })}
                >
                  White (Reveal)
                </button>
                <button
                  style={{ ...btnStyle, background: '#71717a', color: '#ffffff' }}
                  onClick={() => onChangeBrush({ color: '#808080' })}
                >
                  Gray (50%)
                </button>
                <button
                  style={{ ...btnStyle, background: '#09090b', color: '#ffffff' }}
                  onClick={() => onChangeBrush({ color: '#000000' })}
                >
                  Black (Hide)
                </button>
              </div>
            )}
          </>
        )}

        {activeTool === 'move' && (
          <>
            <button style={btnStyle} onClick={() => props.onFlipLayer('h')} disabled={!doc}>
              <FlipHorizontal size={12} /> Flip H
            </button>
            <button style={btnStyle} onClick={() => props.onFlipLayer('v')} disabled={!doc}>
              <FlipVertical size={12} /> Flip V
            </button>
            <button style={btnStyle} onClick={props.onRotateLayer90} disabled={!doc}>
              <RotateCw size={12} /> Rotate 90°
            </button>
          </>
        )}

        {activeTool === 'crop' && (
          <>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              Ratio:
              <select
                value={cropAspect}
                onChange={(e) => onChangeCropAspect(e.target.value)}
                style={{
                  background: '#27272a',
                  color: '#e4e4e7',
                  border: '1px solid #3f3f46',
                  borderRadius: 3,
                  padding: '2px 5px',
                  fontSize: 11,
                }}
              >
                <option value="free">Free</option>
                <option value="1:1">1:1 Square</option>
                <option value="4:3">4:3</option>
                <option value="16:9">16:9</option>
                <option value="3:2">3:2</option>
              </select>
            </label>
            {hasPendingCrop && (
              <>
                <button
                  style={{ ...btnStyle, background: '#2563eb', borderColor: '#3b82f6' }}
                  onClick={onApplyCrop}
                >
                  <Check size={12} /> Apply Crop
                </button>
                <button style={btnStyle} onClick={onCancelCrop}>
                  <X size={12} /> Cancel
                </button>
              </>
            )}
          </>
        )}

        {!isSelectionTool && !isBrushTool && activeTool !== 'move' && activeTool !== 'crop' && (
          <span>Click or drag on the canvas to use {activeTool.replace('-', ' ')}.</span>
        )}
      </div>
    </header>
  );
};
