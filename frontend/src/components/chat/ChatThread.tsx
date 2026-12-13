import React, { useEffect, useRef } from 'react';
import { Conversation } from '../../hooks/useConversation';
import { AiEditOperation, DocumentTab } from '../../engine/types';
import { EditResult } from './EditResult';

interface Props {
  doc: DocumentTab;
  conversation: Conversation;
  onShowArea: (op: AiEditOperation) => void;
}

export function ChatThread({ doc, conversation, onShowArea }: Props) {
  const end = useRef<HTMLDivElement>(null);
  const { messages, stage } = conversation;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, stage]);

  return (
    <div className="chat-thread" role="log" aria-live="polite">
      {messages.length === 0 && (
        <p className="chat-hint">
          Say what you want, for example “brighten the left half of the sky”, “remove the lamp” or “make it look like
          morning light”.
        </p>
      )}
      {messages.map((message) => (
        <div
          key={message.id}
          className={`chat-message chat-${message.from}${message.isError ? ' chat-error' : ''}`}
        >
          <div>{message.text}</div>
          {message.notes?.map((note) => (
            <div key={note} className="chat-note">{note}</div>
          ))}
          {message.choices && (
            <div className="chat-actions">
              {message.choices.map((choice) => (
                <button key={choice.label} type="button" onClick={() => conversation.choose(choice)}>
                  {choice.label}
                </button>
              ))}
            </div>
          )}
          {message.opIds && (
            <EditResult opIds={message.opIds} doc={doc} conversation={conversation} onShowArea={onShowArea} />
          )}
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}
