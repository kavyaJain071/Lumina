import React, { useRef, useState } from 'react';
import { Conversation } from '../../hooks/useConversation';
import { AiEditOperation, BasicAdjustments, ConversationalSubOperation, DocumentTab } from '../../engine/types';

const SLIDERS: Partial<Record<keyof BasicAdjustments, { label: string; min: number; max: number; step: number }>> = {
  exposure: { label: 'Brightness', min: -2, max: 2, step: 0.05 },
  contrast: { label: 'Contrast', min: -100, max: 100, step: 1 },
  highlights: { label: 'Highlights', min: -100, max: 100, step: 1 },
  shadows: { label: 'Shadows', min: -100, max: 100, step: 1 },
  temperature: { label: 'Warmth', min: -100, max: 100, step: 1 },
  tint: { label: 'Tint', min: -100, max: 100, step: 1 },
  saturation: { label: 'Saturation', min: -100, max: 100, step: 1 },
  vibrance: { label: 'Vibrance', min: -100, max: 100, step: 1 },
};

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  onCommit: (label: string) => void;
}) {
  // Moving the slider previews live; letting go records one history step.
  const changed = useRef(false);
  const commit = () => {
    if (!changed.current) return;
    changed.current = false;
    props.onCommit(props.label);
  };
  return (
    <label className="chat-slider">
      <span>{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => {
          changed.current = true;
          props.onChange(Number(e.target.value));
        }}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <output>{props.step < 1 ? props.value.toFixed(2) : Math.round(props.value)}</output>
    </label>
  );
}

function ToneSliders({ op, conversation }: { op: AiEditOperation; conversation: Conversation }) {
  const meta = op.conversational!;
  const setSetting = (sub: ConversationalSubOperation, key: keyof BasicAdjustments, value: number) =>
    conversation.changeEdit(op.id, (current) => {
      const conv = current.conversational!;
      const subOperations = conv.subOperations?.map((s) =>
        s.id === sub.id ? { ...s, adjustments: { ...s.adjustments, [key]: value } } : s
      );
      const isPrimary = conv.subOperations?.[0]?.id === sub.id;
      return {
        ...current,
        conversational: {
          ...conv,
          subOperations,
          adjustments: isPrimary ? { ...conv.adjustments, [key]: value } : conv.adjustments,
        },
      };
    });

  return (
    <>
      <Slider
        label="Strength"
        min={10}
        max={200}
        step={1}
        value={meta.intensityScale * 100}
        onChange={(value) =>
          conversation.changeEdit(op.id, (current) => ({
            ...current,
            conversational: { ...current.conversational!, intensityScale: value / 100 },
          }))
        }
        onCommit={conversation.commitChange}
      />
      {meta.subOperations?.map((sub) => (
        <fieldset key={sub.id} className="chat-part">
          {(meta.subOperations?.length ?? 0) > 1 && <legend>{sub.regionLabel}</legend>}
          {(Object.keys(sub.adjustments) as (keyof BasicAdjustments)[]).map((key) => {
            const slider = SLIDERS[key];
            return slider ? (
              <Slider key={key} {...slider} value={sub.adjustments[key]!} onChange={(v) => setSetting(sub, key, v)}
                onCommit={conversation.commitChange}
              />
            ) : null;
          })}
        </fieldset>
      ))}
    </>
  );
}

interface Props {
  opIds: string[];
  doc: DocumentTab;
  conversation: Conversation;
  onShowArea: (op: AiEditOperation) => void;
}

/** The buttons under a reply that changed the photo. */
export function EditResult({ opIds, doc, conversation, onShowArea }: Props) {
  const [adjusting, setAdjusting] = useState(false);
  const ops = (doc.aiOperations ?? []).filter((o) => opIds.includes(o.id));
  if (ops.length === 0) return <div className="chat-note">Removed from the photo.</div>;
  const tunable = ops.filter((o) => o.conversational || o.opacity !== undefined);
  const main = ops[ops.length - 1];

  return (
    <div className="chat-result">
      <div className="chat-actions">
        <button type="button" onClick={() => conversation.undoEdit(opIds)}>Undo</button>
        {tunable.length > 0 && (
          <>
            <button type="button" onClick={() => conversation.strengthen(tunable.map((o) => o.id), 0.75)}>Less</button>
            <button type="button" onClick={() => conversation.strengthen(tunable.map((o) => o.id), 1.3)}>More</button>
            <button type="button" aria-expanded={adjusting} onClick={() => setAdjusting((v) => !v)}>Adjust</button>
          </>
        )}
        <button type="button" onClick={() => onShowArea(main)}>Show area</button>
      </div>
      {adjusting &&
        tunable.map((op) =>
          op.conversational ? (
            <ToneSliders key={op.id} op={op} conversation={conversation} />
          ) : (
            <Slider
              key={op.id}
              label="Strength"
              min={op.kind === 'restyle' ? 0 : 10}
              max={100}
              step={1}
              value={(op.opacity ?? 1) * 100}
              onChange={(value) => conversation.changeEdit(op.id, (current) => ({ ...current, opacity: value / 100 }))}
              onCommit={conversation.commitChange}
            />
          )
        )}
      <details className="chat-details">
        <summary>Details</summary>
        {ops.map((op) => (
          <dl key={op.id}>
            <dt>Area</dt>
            <dd>
              {op.conversational?.regionLabel ?? op.operationName} · {op.maskAreaPercent}% of the photo ·{' '}
              {op.segmentationMethod}
            </dd>
            <dt>{op.kind === 'restyle' && !op.isGenerative ? 'Method' : 'Model'}</dt>
            <dd>{op.conversational ? op.conversational.modelUsed ?? 'None (parametric)' : op.inpaintingModel}</dd>
            {op.conversational?.slmModelId && (
              <>
                <dt>Request read by</dt>
                <dd>{op.conversational.slmModelId}</dd>
              </>
            )}
            <dt>New pixels</dt>
            <dd>{op.isGenerative ? 'AI-generated' : 'None'}</dd>
            {op.processingTimeMs > 0 && (
              <>
                <dt>Time</dt>
                <dd>{(op.processingTimeMs / 1000).toFixed(1)} s</dd>
              </>
            )}
            <dt>Footprint</dt>
            <dd>{op.aiFootprintEstimate}</dd>
          </dl>
        ))}
      </details>
    </div>
  );
}
