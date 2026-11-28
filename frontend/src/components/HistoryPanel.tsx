import React from 'react';
import { History } from 'lucide-react';
import { DocumentTab } from '../engine/types';

interface HistoryPanelProps {
  doc: DocumentTab;
  onJumpToHistory: (index: number) => void;
}

export const HistoryPanel: React.FC<HistoryPanelProps> = ({ doc, onJumpToHistory }) => {
  return (
    <div style={{ padding: 6, overflowY: 'auto', height: '100%' }}>
      {doc.history.map((entry, idx) => {
        const isCurrent = idx === doc.historyIndex;
        const isFuture = idx > doc.historyIndex;
        return (
          <div
            key={entry.id}
            onClick={() => onJumpToHistory(idx)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 8px',
              marginBottom: 2,
              borderRadius: 4,
              backgroundColor: isCurrent ? 'rgba(59,130,246,0.2)' : '#232328',
              border: isCurrent ? '1px solid #3b82f6' : '1px solid transparent',
              opacity: isFuture ? 0.45 : 1,
              cursor: 'pointer',
              fontSize: 11,
            }}
          >
            <History size={12} color={isCurrent ? '#60a5fa' : '#71717a'} />
            <span style={{ flex: 1 }}>{entry.label}</span>
          </div>
        );
      })}
    </div>
  );
};
