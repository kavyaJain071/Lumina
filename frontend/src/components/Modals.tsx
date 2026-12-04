import React, { useState } from 'react';
import { Trash2, X } from 'lucide-react';

export interface ProjectSummaryItem {
  id: string;
  name: string;
  width: number;
  height: number;
  updatedAt: string;
  layerCount: number;
}

export const NewDocModal: React.FC<{
  onClose: () => void;
  onCreate: (name: string, width: number, height: number, bg: string) => void;
}> = ({ onClose, onCreate }) => {
  const [name, setName] = useState('Untitled Artwork');
  const [width, setWidth] = useState(1280);
  const [height, setHeight] = useState(800);
  const [bg, setBg] = useState('#1e1e24');

  return (
    <div style={backdropStyle}>
      <div style={modalStyle}>
        <div style={headerStyle}>
          <span>New Document</span>
          <button onClick={onClose} style={closeBtnStyle}>
            <X size={15} />
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14 }}>
          <label style={labelStyle}>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} style={inputStyle} />
          </label>
          <div style={{ display: 'flex', gap: 10 }}>
            <label style={{ ...labelStyle, flex: 1 }}>
              Width (px)
              <input type="number" min={64} max={4096} value={width} onChange={(e) => setWidth(Number(e.target.value))} style={inputStyle} />
            </label>
            <label style={{ ...labelStyle, flex: 1 }}>
              Height (px)
              <input type="number" min={64} max={4096} value={height} onChange={(e) => setHeight(Number(e.target.value))} style={inputStyle} />
            </label>
          </div>
          <label style={labelStyle}>
            Background
            <select value={bg} onChange={(e) => setBg(e.target.value)} style={inputStyle}>
              <option value="transparent">Transparent</option>
              <option value="#ffffff">White</option>
              <option value="#1e1e24">Dark Slate</option>
              <option value="#000000">Black</option>
            </select>
          </label>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button onClick={onClose} style={secondaryBtn}>
              Cancel
            </button>
            <button
              onClick={() => onCreate(name, width, height, bg)}
              style={primaryBtn}
            >
              Create
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ProjectsModal: React.FC<{
  projects: ProjectSummaryItem[];
  onClose: () => void;
  onEndSession: () => void;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
}> = ({ projects, onClose, onLoad, onDelete, onEndSession }) => {
  return (
    <div style={backdropStyle}>
      <div style={{ ...modalStyle, width: 460 }}>
        <div style={headerStyle}>
          <span>Session Projects</span>
          <button onClick={onEndSession} style={secondaryBtn}>End session and clear copies</button>
          <button onClick={onClose} style={closeBtnStyle}>
            <X size={15} />
          </button>
        </div>
        <div style={{ padding: 12, maxHeight: 340, overflowY: 'auto' }}>
          {projects.length === 0 ? (
            <div style={{ color: '#71717a', textAlign: 'center', padding: 24 }}>
              No saved projects yet. Click Save in the top bar to save your current document.
            </div>
          ) : (
            projects.map((p) => (
              <div
                key={p.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '8px 10px',
                  backgroundColor: '#27272a',
                  borderRadius: 5,
                  marginBottom: 6,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600, fontSize: 12 }}>{p.name}</div>
                  <div style={{ fontSize: 10, color: '#a1a1aa' }}>
                    {p.width}×{p.height}px · {p.layerCount} layers · {new Date(p.updatedAt).toLocaleString()}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => onLoad(p.id)} style={primaryBtn}>
                    Open
                  </button>
                  <button onClick={() => onDelete(p.id)} style={secondaryBtn} title="Delete Project">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(0,0,0,0.65)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 100,
};

const modalStyle: React.CSSProperties = {
  width: 360,
  backgroundColor: '#202024',
  border: '1px solid #3f3f46',
  borderRadius: 8,
  overflow: 'hidden',
  boxShadow: '0 24px 60px rgba(0,0,0,0.6)',
};

const headerStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 14px',
  borderBottom: '1px solid #303036',
  fontWeight: 600,
};

const closeBtnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: '#a1a1aa',
  cursor: 'pointer',
};

const labelStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 11,
  color: '#d4d4d8',
};

const inputStyle: React.CSSProperties = {
  backgroundColor: '#18181b',
  border: '1px solid #3f3f46',
  borderRadius: 4,
  padding: '6px 8px',
  color: '#e4e4e7',
  fontSize: 12,
};

const primaryBtn: React.CSSProperties = {
  backgroundColor: '#2563eb',
  border: '1px solid #3b82f6',
  color: '#fff',
  borderRadius: 4,
  padding: '5px 12px',
  fontSize: 11,
  cursor: 'pointer',
};

const secondaryBtn: React.CSSProperties = {
  backgroundColor: '#27272a',
  border: '1px solid #3f3f46',
  color: '#e4e4e7',
  borderRadius: 4,
  padding: '5px 10px',
  fontSize: 11,
  cursor: 'pointer',
};
