import React, { useState } from 'react';
import { exportAiDisclosureJson, exportDocumentAsImage } from '../../engine/projectSerializer';
import { DocumentTab } from '../../engine/types';

interface Props {
  doc: DocumentTab;
  onClose: () => void;
  onSaveProject: () => void;
}

const FORMATS = [
  ['image/jpeg', 'JPEG'],
  ['image/png', 'PNG'],
  ['image/webp', 'WebP'],
] as const;

export function ExportSheet({ doc, onClose, onSaveProject }: Props) {
  const [format, setFormat] = useState<(typeof FORMATS)[number][0]>('image/jpeg');
  const [quality, setQuality] = useState(92);
  const [scale, setScale] = useState(1);
  const [disclose, setDisclose] = useState(true);
  const edited = (doc.aiOperations ?? []).some((o) => o.enabled);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label="Export photo" onClick={(e) => e.stopPropagation()}>
        <h2>Export photo</h2>
        <div className="chat-actions">
          {FORMATS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={format === value} onClick={() => setFormat(value)}>
              {label}
            </button>
          ))}
        </div>
        <label className="chat-slider">
          <span>Size</span>
          <select value={scale} onChange={(e) => setScale(Number(e.target.value))}>
            {[1, 0.75, 0.5, 0.25].map((value) => (
              <option key={value} value={value}>
                {Math.round(doc.width * value)} × {Math.round(doc.height * value)}
              </option>
            ))}
          </select>
          <output />
        </label>
        {format !== 'image/png' && (
          <label className="chat-slider">
            <span>Quality</span>
            <input type="range" min={50} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} />
            <output>{quality}</output>
          </label>
        )}
        {edited && (
          <label className="sheet-check">
            <input type="checkbox" checked={disclose} onChange={(e) => setDisclose(e.target.checked)} />
            Also save a record of the AI edits
          </label>
        )}
        <div className="chat-actions">
          <button
            type="button"
            className="primary"
            onClick={() => {
              exportDocumentAsImage(doc, format, { quality: quality / 100, scale });
              if (edited && disclose) exportAiDisclosureJson(doc);
              onClose();
            }}
          >
            Download
          </button>
          <button type="button" onClick={() => { onSaveProject(); onClose(); }}>Save project</button>
          <button type="button" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
