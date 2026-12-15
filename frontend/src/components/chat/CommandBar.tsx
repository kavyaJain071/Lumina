import React, { useRef, useState } from 'react';
import { Mic, Send, Square } from 'lucide-react';
import { Conversation } from '../../hooks/useConversation';
import { ToolId } from '../../engine/types';

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}

const speechApi = (): (new () => SpeechRecognitionLike) | undefined => {
  const w = window as unknown as Record<string, new () => SpeechRecognitionLike>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

interface Props {
  conversation: Conversation;
  suggestions: string[];
  /** Area tools are offered where the screen has no toolbar of its own. */
  areaTool?: ToolId;
  onAreaTool?: (tool: ToolId) => void;
  onMorphSelection?: (delta: number) => void;
  selectionDocId?: string;
}

const AREA_TOOLS: [ToolId, string][] = [
  ['smart-remove', 'Tap object'],
  ['selection-brush-add', 'Paint'],
  ['selection-brush-sub', 'Erase'],
];

export function CommandBar({ conversation, suggestions, areaTool, onAreaTool, onMorphSelection, selectionDocId }: Props) {
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const busy = conversation.stage !== null;
  const reviewingRelight = conversation.reviewDoc !== null;
  const removalArea = conversation.removalArea;
  const Speech = speechApi();

  const toggleMic = () => {
    if (listening) {
      recognition.current?.stop();
      return;
    }
    if (!Speech) return;
    const session = new Speech();
    session.lang = navigator.language || 'en-US';
    session.interimResults = false;
    session.onresult = (event) => setText(event.results[0][0].transcript);
    session.onend = () => setListening(false);
    session.onerror = () => setListening(false);
    recognition.current = session;
    session.start();
    setListening(true);
  };

  return (
    <div className="command-bar">
      {!busy && !reviewingRelight && onAreaTool && (conversation.pending || selectionDocId) && (
        <div className="command-area" role="group" aria-label="Choose the area">
          {AREA_TOOLS.map(([tool, label]) => (
            <button key={tool} type="button" aria-pressed={areaTool === tool} onClick={() => onAreaTool(tool)}>
              {label}
            </button>
          ))}
          {!conversation.pending && selectionDocId && (
            <button type="button" onClick={() => conversation.clearSelection(selectionDocId)}>Clear area</button>
          )}
        </div>
      )}
      {reviewingRelight && !busy && (
        <div className="command-confirm" role="group" aria-label="Review Morning Relight">
          <button type="button" className="primary" onClick={conversation.applyReview}>Apply Relight</button>
          <button type="button" onClick={conversation.toggleReviewArea}>
            {conversation.showingReviewArea ? 'Hide area' : 'Show area'}
          </button>
          <button type="button" onClick={conversation.cancelReview}>Cancel</button>
        </div>
      )}
      {conversation.askingGpu && !busy && (
        <div className="command-confirm" role="group" aria-label="Send to the GPU service?">
          <button type="button" className="primary" onClick={() => conversation.answerGpu(true)}>Send</button>
          <button type="button" onClick={() => conversation.answerGpu(false)}>Don't send</button>
        </div>
      )}
      {conversation.pending && !conversation.askingGpu && !busy && (
        <>
          {removalArea && (
            <div className="command-status" aria-live="polite">
              {removalArea.warning ?? `Selected area: ${removalArea.areaPercent}%`}
            </div>
          )}
          <div className="command-confirm">
            {removalArea?.valid && onMorphSelection && (
              <>
                <button type="button" onClick={() => onMorphSelection(2)}>Grow</button>
                <button type="button" onClick={() => onMorphSelection(-2)}>Shrink</button>
              </>
            )}
            <button type="button" className="primary" onClick={conversation.confirm}>Confirm</button>
            <button type="button" onClick={conversation.cancelPending}>Cancel</button>
          </div>
        </>
      )}
      {busy && (
        <div className="command-status" role="status">
          <span className="spinner animate-spin" />
          <span>{conversation.stage}…</span>
          <button type="button" onClick={conversation.cancel}>Cancel</button>
        </div>
      )}
      {!busy && !conversation.pending && suggestions.length > 0 && (
        <div className="command-suggestions">
          {suggestions.map((suggestion) => (
            <button key={suggestion} type="button" onClick={() => conversation.submit(suggestion)}>
              {suggestion}
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || !text.trim()) return;
          conversation.submit(text);
          setText('');
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={selectionDocId && !conversation.pending && !reviewingRelight ? 'Tap more, or "remove these"' : 'Describe your edit…'}
          aria-label="Describe your edit"
          enterKeyHint="send"
        />
        {Speech && (
          <button
            type="button"
            onClick={toggleMic}
            aria-pressed={listening}
            aria-label={listening ? 'Stop listening' : 'Speak your edit'}
            title="Voice input. Your browser may send the audio to its speech provider."
          >
            {listening ? <Square size={18} /> : <Mic size={18} />}
          </button>
        )}
        <button type="submit" className="primary" disabled={busy || !text.trim()} aria-label="Apply edit">
          <Send size={18} />
        </button>
      </form>
    </div>
  );
}
