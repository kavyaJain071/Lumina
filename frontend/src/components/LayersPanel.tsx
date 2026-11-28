import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Plus,
  Trash2,
  Copy,
  FolderPlus,
  SlidersHorizontal,
  Layers,
  ChevronUp,
  ChevronDown,
  ScanEye,
  Combine,
} from 'lucide-react';
import { BLEND_MODES, BlendMode, DocumentTab, Layer } from '../engine/types';

interface LayersPanelProps {
  doc: DocumentTab;
  editingMask: boolean;
  onSetEditingMask: (val: boolean) => void;
  onSelectLayer: (id: string) => void;
  onToggleVisibility: (id: string) => void;
  onToggleLock: (id: string) => void;
  onRenameLayer: (id: string, name: string) => void;
  onChangeOpacity: (opacity: number) => void;
  onChangeBlendMode: (mode: BlendMode) => void;
  onAddRasterLayer: () => void;
  onAddAdjustmentLayer: () => void;
  onAddGroup: () => void;
  onDuplicateLayer: () => void;
  onDeleteLayer: () => void;
  onMoveLayer: (dir: 'up' | 'down') => void;
  onMergeDown: () => void;
  onFlatten: () => void;
  onAddMask: (mode: 'reveal' | 'hide' | 'selection') => void;
  onToggleMaskEnabled: () => void;
  onInvertMask: () => void;
  onToggleMaskOverlay: () => void;
  onChangeMaskDensity: (v: number) => void;
  onDeleteMask: () => void;
}

export const LayersPanel: React.FC<LayersPanelProps> = (props) => {
  const { doc, editingMask } = props;
  const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  const startRename = (l: Layer) => {
    setRenamingId(l.id);
    setRenameText(l.name);
  };

  const commitRename = () => {
    if (renamingId && renameText.trim()) {
      props.onRenameLayer(renamingId, renameText.trim());
    }
    setRenamingId(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Blend Mode & Opacity */}
      <div
        style={{
          padding: '8px 10px',
          borderBottom: '1px solid #303036',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <select
            value={activeLayer?.blendMode ?? 'normal'}
            disabled={!activeLayer}
            onChange={(e) => props.onChangeBlendMode(e.target.value as BlendMode)}
            style={{
              flex: 1,
              backgroundColor: '#27272a',
              color: '#e4e4e7',
              border: '1px solid #3f3f46',
              borderRadius: 4,
              padding: '3px 6px',
              fontSize: 11,
            }}
          >
            {BLEND_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
          <span style={{ fontSize: 11, color: '#a1a1aa', minWidth: 36, textAlign: 'right' }}>
            {activeLayer?.opacity ?? 100}%
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 10, color: '#a1a1aa', width: 46 }}>Opacity</span>
          <input
            type="range"
            min={0}
            max={100}
            disabled={!activeLayer}
            value={activeLayer?.opacity ?? 100}
            onChange={(e) => props.onChangeOpacity(Number(e.target.value))}
            style={{ flex: 1 }}
          />
        </div>
      </div>

      {/* Layer Stack */}
      <div style={{ flex: 1, overflowY: 'auto', padding: 4 }}>
        {doc.layers.map((layer) => {
          const isActive = layer.id === doc.activeLayerId;
          return (
            <div
              key={layer.id}
              onClick={() => props.onSelectLayer(layer.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '5px 6px',
                marginBottom: 2,
                borderRadius: 4,
                backgroundColor: isActive ? 'rgba(59,130,246,0.18)' : '#232328',
                border: isActive ? '1px solid #3b82f6' : '1px solid transparent',
                cursor: 'pointer',
              }}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  props.onToggleVisibility(layer.id);
                }}
                style={{ background: 'none', border: 'none', color: layer.visible ? '#e4e4e7' : '#52525b', cursor: 'pointer', padding: 2 }}
                title="Toggle Visibility"
              >
                {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>

              {/* Layer Thumbnail */}
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSelectLayer(layer.id);
                  props.onSetEditingMask(false);
                }}
                className="checkerboard"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 3,
                  overflow: 'hidden',
                  border: isActive && !editingMask ? '1.5px solid #60a5fa' : '1px solid #3f3f46',
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {layer.thumbnailUrl ? (
                  <img src={layer.thumbnailUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                ) : (
                  <Layers size={13} color="#a1a1aa" />
                )}
              </div>

              {/* Mask Thumbnail if present */}
              {layer.mask && (
                <div
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onSelectLayer(layer.id);
                    props.onSetEditingMask(true);
                  }}
                  title="Click to paint on Layer Mask"
                  style={{
                    width: 22,
                    height: 28,
                    borderRadius: 3,
                    backgroundColor: '#18181b',
                    border: isActive && editingMask ? '1.5px solid #f59e0b' : '1px solid #52525b',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    opacity: layer.mask.enabled ? 1 : 0.4,
                  }}
                >
                  <ScanEye size={12} color={isActive && editingMask ? '#fbbf24' : '#d4d4d8'} />
                </div>
              )}

              {/* Name */}
              <div style={{ flex: 1, minWidth: 0 }} onDoubleClick={() => startRename(layer)}>
                {renamingId === layer.id ? (
                  <input
                    autoFocus
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setRenamingId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      width: '100%',
                      background: '#18181b',
                      color: '#fff',
                      border: '1px solid #3b82f6',
                      borderRadius: 2,
                      padding: '1px 4px',
                      fontSize: 11,
                    }}
                  />
                ) : (
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: isActive ? 600 : 400,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {layer.name}
                  </div>
                )}
                <div style={{ fontSize: 9, color: '#71717a' }}>
                  {layer.type === 'adjustment' ? 'Adjustment' : layer.type === 'group' ? 'Group' : layer.blendMode}
                </div>
              </div>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  props.onToggleLock(layer.id);
                }}
                style={{ background: 'none', border: 'none', color: layer.locked ? '#f59e0b' : '#52525b', cursor: 'pointer', padding: 2 }}
                title="Lock/Unlock Layer"
              >
                {layer.locked ? <Lock size={12} /> : <Unlock size={12} />}
              </button>
            </div>
          );
        })}
      </div>

      {/* Mask Properties (when active layer has a mask) */}
      {activeLayer?.mask && (
        <div
          style={{
            padding: '8px 10px',
            borderTop: '1px solid #303036',
            backgroundColor: '#1c1c20',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 10, fontWeight: 600, color: '#fbbf24' }}>LAYER MASK</span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button style={miniBtn(activeLayer.mask.enabled)} onClick={props.onToggleMaskEnabled}>
                {activeLayer.mask.enabled ? 'On' : 'Off'}
              </button>
              <button style={miniBtn(activeLayer.mask.showOverlay)} onClick={props.onToggleMaskOverlay}>
                Overlay
              </button>
              <button style={miniBtn(false)} onClick={props.onInvertMask}>
                Invert
              </button>
              <button style={miniBtn(false)} onClick={props.onDeleteMask}>
                Del
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10, color: '#a1a1aa', width: 46 }}>Density</span>
            <input
              type="range"
              min={0}
              max={100}
              value={activeLayer.mask.density}
              onChange={(e) => props.onChangeMaskDensity(Number(e.target.value))}
              style={{ flex: 1 }}
            />
            <span style={{ fontSize: 10, width: 28, textAlign: 'right' }}>{activeLayer.mask.density}%</span>
          </div>
        </div>
      )}

      {/* Layer Actions Footer */}
      <div
        style={{
          padding: '6px 8px',
          borderTop: '1px solid #303036',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          backgroundColor: '#1e1e22',
        }}
      >
        <div style={{ display: 'flex', gap: 3 }}>
          <button style={footerIconBtn} onClick={props.onAddRasterLayer} title="New Raster Layer">
            <Plus size={14} />
          </button>
          <button style={footerIconBtn} onClick={props.onAddAdjustmentLayer} title="New Adjustment Layer">
            <SlidersHorizontal size={13} />
          </button>
          <button style={footerIconBtn} onClick={props.onAddGroup} title="New Group">
            <FolderPlus size={13} />
          </button>
          <button
            style={footerIconBtn}
            onClick={() => props.onAddMask(doc.selection?.active ? 'selection' : 'reveal')}
            title={doc.selection?.active ? 'Create Mask from Selection' : 'Add Layer Mask (Reveal All)'}
          >
            <ScanEye size={13} />
          </button>
          <button style={footerIconBtn} onClick={props.onDuplicateLayer} title="Duplicate Layer">
            <Copy size={13} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 3 }}>
          <button style={footerIconBtn} onClick={() => props.onMoveLayer('up')} title="Move Layer Up">
            <ChevronUp size={14} />
          </button>
          <button style={footerIconBtn} onClick={() => props.onMoveLayer('down')} title="Move Layer Down">
            <ChevronDown size={14} />
          </button>
          <button style={footerIconBtn} onClick={props.onMergeDown} title="Merge Down">
            <Combine size={13} />
          </button>
          <button style={footerIconBtn} onClick={props.onDeleteLayer} title="Delete Layer">
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </div>
  );
};

const footerIconBtn: React.CSSProperties = {
  background: '#27272a',
  border: '1px solid #3f3f46',
  color: '#d4d4d8',
  borderRadius: 4,
  width: 24,
  height: 24,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const miniBtn = (active: boolean): React.CSSProperties => ({
  background: active ? 'rgba(245,158,11,0.22)' : '#27272a',
  border: active ? '1px solid #f59e0b' : '1px solid #3f3f46',
  color: active ? '#fbbf24' : '#d4d4d8',
  borderRadius: 3,
  padding: '1px 5px',
  fontSize: 10,
  cursor: 'pointer',
});
