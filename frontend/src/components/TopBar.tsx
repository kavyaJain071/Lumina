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
import { BrushSettings, DocumentTab, SelectionMode, TextLayerData, ToolId } from '../engine/types';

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
  onAddImageLayer?: () => void;
  onOpenResizeDoc?: () => void;
  onRotateDoc?: (angle: 90 | -90 | 180) => void;
  onFlipDoc?: (axis: 'h' | 'v') => void;
  maintainAspectRatio?: boolean;
  onToggleMaintainAspect?: () => void;
  onTransformActiveLayer?: (patch: { x?: number; y?: number; width?: number; height?: number; rotation?: number }) => void;
  onAlignActiveLayer?: (align: { horizontal?: 'left' | 'center' | 'right'; vertical?: 'top' | 'center' | 'bottom' }) => void;
  onResetLayerTransform?: () => void;
  onUpdateActiveText?: (patch: Partial<TextLayerData>) => void;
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
  onSelectTool?: (tool: ToolId) => void;
  onMorphSelection?: (delta: number) => void;
  onFeatherSelection?: (radius: number) => void;
  onCleanupSelection?: () => void;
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
    'selection-brush-add',
    'selection-brush-sub',
  ].includes(activeTool);

  const isSelectionBrush = activeTool === 'selection-brush-add' || activeTool === 'selection-brush-sub';
  const showSelectionControls = isSelectionTool || Boolean(doc?.selection?.active);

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
          {props.onAddImageLayer && (
            <button style={btnStyle} onClick={props.onAddImageLayer} disabled={!doc} title="Add Image as Layer">
              + Image Layer
            </button>
          )}
          {props.onOpenResizeDoc && (
            <button style={btnStyle} onClick={props.onOpenResizeDoc} disabled={!doc} title="Resize Document Dimensions">
              Resize
            </button>
          )}
          {props.onRotateDoc && (
            <button style={btnStyle} onClick={() => props.onRotateDoc?.(90)} disabled={!doc} title="Rotate Document 90° CW">
              <RotateCw size={12} /> Doc 90°
            </button>
          )}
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
          minHeight: 32,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          padding: '4px 12px',
          backgroundColor: '#1c1c20',
          fontSize: 11,
          color: '#a1a1aa',
        }}
      >
        <span style={{ color: '#e4e4e7', fontWeight: 600, textTransform: 'uppercase', fontSize: 10 }}>
          {activeTool.replace(/-/g, ' ')}
        </span>
        <div style={{ width: 1, height: 16, backgroundColor: '#3f3f46' }} />

        {showSelectionControls && (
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
            {props.onSelectTool && (
              <>
                <button
                  style={{
                    ...btnStyle,
                    borderColor: activeTool === 'selection-brush-add' ? '#3b82f6' : '#3f3f46',
                    backgroundColor: activeTool === 'selection-brush-add' ? 'rgba(59,130,246,0.22)' : '#27272a',
                    color: activeTool === 'selection-brush-add' ? '#93c5fd' : '#d4d4d8',
                  }}
                  onClick={() => props.onSelectTool?.('selection-brush-add')}
                  disabled={!doc}
                  title="Paint Add to Selection / Mask"
                >
                  + Paint Add
                </button>
                <button
                  style={{
                    ...btnStyle,
                    borderColor: activeTool === 'selection-brush-sub' ? '#ef4444' : '#3f3f46',
                    backgroundColor: activeTool === 'selection-brush-sub' ? 'rgba(239,68,68,0.2)' : '#27272a',
                    color: activeTool === 'selection-brush-sub' ? '#fca5a5' : '#d4d4d8',
                  }}
                  onClick={() => props.onSelectTool?.('selection-brush-sub')}
                  disabled={!doc?.selection}
                  title="Paint Subtract from Selection / Mask"
                >
                  - Paint Sub
                </button>
              </>
            )}
            {isSelectionBrush && (
              <>
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  Size: {brush.size}px
                  <input
                    type="range"
                    min={2}
                    max={150}
                    value={brush.size}
                    onChange={(e) => onChangeBrush({ size: Number(e.target.value) })}
                    style={{ width: 70 }}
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
                    style={{ width: 60 }}
                  />
                </label>
              </>
            )}
            {doc?.selection?.active && props.onMorphSelection && (
              <>
                <button style={btnStyle} onClick={() => props.onMorphSelection?.(2)} title="Grow selection 2px">
                  Grow +2
                </button>
                <button style={btnStyle} onClick={() => props.onMorphSelection?.(-2)} title="Shrink selection 2px">
                  Shrink -2
                </button>
              </>
            )}
            {doc?.selection?.active && props.onFeatherSelection && (
              <button style={btnStyle} onClick={() => props.onFeatherSelection?.(2)} title="Feather selection edge 2px">
                Feather +2
              </button>
            )}
            {doc?.selection?.active && props.onCleanupSelection && (
              <button style={btnStyle} onClick={props.onCleanupSelection} title="Smooth selection mask">
                Smooth
              </button>
            )}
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

        {activeTool === 'move' && (() => {
          const al = doc?.layers.find((l) => l.id === doc.activeLayerId);
          return (
            <>
              <button style={btnStyle} onClick={() => props.onFlipLayer('h')} disabled={!doc}>
                <FlipHorizontal size={12} /> Flip H
              </button>
              <button style={btnStyle} onClick={() => props.onFlipLayer('v')} disabled={!doc}>
                <FlipVertical size={12} /> Flip V
              </button>
              <button style={btnStyle} onClick={props.onRotateLayer90} disabled={!doc}>
                <RotateCw size={12} /> 90°
              </button>
              {props.onToggleMaintainAspect && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={props.maintainAspectRatio !== false}
                    onChange={props.onToggleMaintainAspect}
                  />
                  Keep Aspect
                </label>
              )}
              {al && props.onTransformActiveLayer && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span>X:</span>
                  <input
                    type="number"
                    value={Math.round(al.x)}
                    onChange={(e) => props.onTransformActiveLayer?.({ x: Number(e.target.value) })}
                    style={{ width: 46, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                  />
                  <span>Y:</span>
                  <input
                    type="number"
                    value={Math.round(al.y)}
                    onChange={(e) => props.onTransformActiveLayer?.({ y: Number(e.target.value) })}
                    style={{ width: 46, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                  />
                  <span>W:</span>
                  <input
                    type="number"
                    value={Math.round(al.width)}
                    onChange={(e) => props.onTransformActiveLayer?.({ width: Number(e.target.value) })}
                    style={{ width: 50, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                  />
                  <span>H:</span>
                  <input
                    type="number"
                    value={Math.round(al.height)}
                    onChange={(e) => props.onTransformActiveLayer?.({ height: Number(e.target.value) })}
                    style={{ width: 50, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                  />
                  <span>Rot:</span>
                  <input
                    type="number"
                    value={Math.round(al.rotation ?? 0)}
                    onChange={(e) => props.onTransformActiveLayer?.({ rotation: Number(e.target.value) })}
                    style={{ width: 42, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                  />
                </div>
              )}
              {props.onAlignActiveLayer && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ horizontal: 'left' })} title="Align Left">L</button>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ horizontal: 'center' })} title="Center Horizontally">CH</button>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ horizontal: 'right' })} title="Align Right">R</button>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ vertical: 'top' })} title="Align Top">T</button>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ vertical: 'center' })} title="Center Vertically">CV</button>
                  <button style={btnStyle} onClick={() => props.onAlignActiveLayer?.({ vertical: 'bottom' })} title="Align Bottom">B</button>
                </div>
              )}
              {props.onResetLayerTransform && (
                <button style={btnStyle} onClick={props.onResetLayerTransform} title="Reset Transform">Reset</button>
              )}
            </>
          );
        })()}

        {(activeTool === 'text' || doc?.layers.find((l) => l.id === doc.activeLayerId)?.type === 'text') && (() => {
          const tl = doc?.layers.find((l) => l.id === doc.activeLayerId);
          if (!tl || tl.type !== 'text' || !tl.text || !props.onUpdateActiveText) {
            return activeTool === 'text' ? <span>Click anywhere on the canvas to create an editable text layer.</span> : null;
          }
          const t = tl.text;
          return (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={t.content}
                onChange={(e) => props.onUpdateActiveText?.({ content: e.target.value })}
                placeholder="Text content"
                style={{ width: 130, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '2px 5px', fontSize: 11 }}
              />
              <select
                value={t.fontFamily}
                onChange={(e) => props.onUpdateActiveText?.({ fontFamily: e.target.value })}
                style={{ background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '2px 4px', fontSize: 11 }}
              >
                <option value="Inter, system-ui, sans-serif">Sans (Inter)</option>
                <option value="Georgia, serif">Serif (Georgia)</option>
                <option value="'Courier New', monospace">Mono</option>
                <option value="Impact, sans-serif">Display (Impact)</option>
              </select>
              <input
                type="number"
                min={8}
                max={240}
                value={t.fontSize}
                onChange={(e) => props.onUpdateActiveText?.({ fontSize: Number(e.target.value) })}
                style={{ width: 46, background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '1px 3px', fontSize: 10 }}
                title="Font Size"
              />
              <button
                style={{ ...btnStyle, fontWeight: 700, borderColor: t.fontWeight === 'bold' ? '#3b82f6' : '#3f3f46' }}
                onClick={() => props.onUpdateActiveText?.({ fontWeight: t.fontWeight === 'bold' ? 'normal' : 'bold' })}
                title="Bold"
              >
                B
              </button>
              <button
                style={{ ...btnStyle, fontStyle: 'italic', borderColor: t.fontStyle === 'italic' ? '#3b82f6' : '#3f3f46' }}
                onClick={() => props.onUpdateActiveText?.({ fontStyle: t.fontStyle === 'italic' ? 'normal' : 'italic' })}
                title="Italic"
              >
                I
              </button>
              <button
                style={{ ...btnStyle, textDecoration: 'underline', borderColor: t.underline ? '#3b82f6' : '#3f3f46' }}
                onClick={() => props.onUpdateActiveText?.({ underline: !t.underline })}
                title="Underline"
              >
                U
              </button>
              <input
                type="color"
                value={t.color}
                onChange={(e) => props.onUpdateActiveText?.({ color: e.target.value })}
                title="Text Color"
                style={{ width: 24, height: 22, padding: 0, border: '1px solid #3f3f46', background: 'transparent' }}
              />
              <select
                value={t.align}
                onChange={(e) => props.onUpdateActiveText?.({ align: e.target.value as 'left' | 'center' | 'right' })}
                style={{ background: '#27272a', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 3, padding: '2px 4px', fontSize: 11 }}
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </div>
          );
        })()}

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
                {doc && <option value={`${doc.width}:${doc.height}`}>Original</option>}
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

        {!showSelectionControls && !isBrushTool && activeTool !== 'move' && activeTool !== 'crop' && activeTool !== 'text' && (
          <span>Click or drag on the canvas to use {activeTool.replace('-', ' ')}.</span>
        )}
      </div>
    </header>
  );
};
