/** Chat state: runs requests, applies their results and remembers what each reply changed. */
import { Dispatch, SetStateAction, useCallback, useMemo, useRef, useState } from 'react';
import { getLayerStateSignature, getWorkingLayerCanvas } from '../engine/compositor';
import { confirmPending, ConversationContext, executePlan, PendingAction, runCommand, Turn } from '../engine/conversation';
import { isLocalWatercolor } from '../engine/generativeRules';
import { pushHistory } from '../engine/history';
import { ConversationalOperationPlan } from '../engine/operationPlanner';
import { scaleIntensity } from '../engine/refine';
import { GPU_CONSENT_KEY, validateMaskForInpaint } from '../engine/smartRemove';
import { combineSelections } from '../engine/selection';
import { AiEditOperation, DocumentTab, InpaintMode, Layer, SelectionState } from '../engine/types';
import { getOrAnalyzeVisualContext } from '../engine/visualContext';

export interface ChatMessage {
  id: string;
  from: 'you' | 'lumina';
  text: string;
  notes?: string[];
  isError?: boolean;
  /** Edits this reply made, so it can undo or strengthen them. */
  opIds?: string[];
  choices?: { label: string; command: string; plan: ConversationalOperationPlan }[];
}

interface Options {
  doc: DocumentTab | null;
  setTabs: Dispatch<SetStateAction<DocumentTab[]>>;
  inpaintMode: InpaintMode;
  useLanguageModel: boolean;
  /** A borrowed GPU is configured, so edits may leave this computer. */
  remoteGpu: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Called when the person has to check or paint an area. */
  onAskForArea: () => void;
}

function editableLayer(doc: DocumentTab): Layer | undefined {
  const active = doc.layers.find((l) => l.id === doc.activeLayerId);
  return active?.canvas ? active : doc.layers.find((l) => l.visible && l.canvas);
}

const newId = () => crypto.randomUUID();

type EditTurn = Extract<Turn, { kind: 'edit' }>;

interface RelightReview {
  source: DocumentTab;
  edit: EditTurn;
  operations: AiEditOperation[];
  selection: SelectionState | null;
  showArea: boolean;
}

export function useConversation(options: Options) {
  const { doc, setTabs, inpaintMode, useLanguageModel, remoteGpu, onUndo, onRedo, onAskForArea } = options;
  const [threads, setThreads] = useState<Record<string, ChatMessage[]>>({});
  const [stage, setStage] = useState<string | null>(null);
  const [pending, setPending] = useState<{ docId: string; action: PendingAction } | null>(null);
  const [review, setReview] = useState<RelightReview | null>(null);
  const [lastOpId, setLastOpId] = useState<string | undefined>(undefined);
  // The waiting edit whose GPU question is on screen.
  const [asked, setAsked] = useState<PendingAction | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const messages = (doc && threads[doc.id]) || [];
  const pendingAction = pending && doc && pending.docId === doc.id ? pending.action : null;
  // A resolved mask is valid for the image and edit stack it was prepared against.
  const activeReview = review && doc && review.source.id === doc.id &&
    review.source.layers === doc.layers && review.source.aiOperations === doc.aiOperations &&
    review.source.activeLayerId === doc.activeLayerId &&
    review.source.width === doc.width && review.source.height === doc.height ? review : null;
  const reviewDoc = activeReview && doc ? {
    ...(activeReview.edit.baseDoc ?? doc),
    zoom: doc.zoom,
    panX: doc.panX,
    panY: doc.panY,
    aiOperations: activeReview.operations,
    selection: activeReview.showArea ? activeReview.selection : null,
  } : null;
  const askingGpu = pendingAction !== null && asked === pendingAction;
  const selection = doc?.selection;
  const width = doc?.width ?? 0;
  const height = doc?.height ?? 0;
  const reviewingRemoval = pendingAction?.type === 'remove';
  const removalArea = useMemo(
    () => reviewingRemoval && selection?.active ? validateMaskForInpaint(selection.mask, width, height) : null,
    [reviewingRemoval, selection, width, height]
  );

  const say = useCallback((docId: string, message: Omit<ChatMessage, 'id'>) => {
    setThreads((all) => ({ ...all, [docId]: [...(all[docId] ?? []).slice(-40), { ...message, id: newId() }] }));
  }, []);

  const changeDoc = useCallback(
    (docId: string, label: string, change: (current: DocumentTab) => DocumentTab) => {
      setTabs((tabs) => tabs.map((t) => (t.id === docId ? pushHistory(change(t), label) : t)));
    },
    [setTabs]
  );

  const clearSelection = useCallback(
    (docId: string) => setTabs((tabs) => tabs.map((t) => (t.id === docId ? { ...t, selection: null } : t))),
    [setTabs]
  );

  const commitEdit = useCallback((edit: EditTurn, source: DocumentTab) => {
    changeDoc(source.id, edit.ops[0].operationName, (current) => {
      const base = edit.baseDoc && current === source ? edit.baseDoc : current;
      return { ...base, selection: null, aiOperations: [...(base.aiOperations ?? []), ...edit.ops] };
    });
    setLastOpId(edit.ops[edit.ops.length - 1].id);
    say(source.id, { from: 'lumina', text: edit.text, notes: edit.notes, opIds: edit.ops.map((op) => op.id) });
  }, [changeDoc, say]);

  const apply = useCallback(
    (turn: Turn, source: DocumentTab, command: string) => {
      const docId = source.id;
      switch (turn.kind) {
        case 'message':
          say(docId, { from: 'lumina', text: turn.text, isError: turn.isError });
          return;
        case 'history':
          (turn.action === 'undo' ? onUndo : onRedo)();
          say(docId, { from: 'lumina', text: turn.action === 'undo' ? 'Undone.' : 'Redone.' });
          return;
        case 'document':
          changeDoc(docId, 'Layer change', () => turn.doc);
          say(docId, { from: 'lumina', text: turn.text });
          return;
        case 'edit':
          commitEdit(turn, source);
          return;
        case 'preview': {
          const { edit } = turn;
          const base = edit.baseDoc ?? source;
          const [op] = edit.ops;
          let selection = combineSelections(null, op.maskData, base.width, base.height, 'replace');
          for (const sub of op.conversational?.subOperations?.slice(1) ?? []) {
            selection = combineSelections(selection, sub.maskData, base.width, base.height, 'add');
          }
          setPending(null);
          setReview({ source, edit, operations: [...(base.aiOperations ?? []), ...edit.ops], selection, showArea: true });
          say(docId, { from: 'lumina', text: turn.text });
          return;
        }
        case 'refine':
          changeDoc(docId, 'Refine edit', (current) => ({
            ...current,
            aiOperations: (current.aiOperations ?? []).map((o) => (o.id === turn.opId ? turn.apply(o) : o)),
          }));
          say(docId, { from: 'lumina', text: turn.text, opIds: [turn.opId] });
          return;
        case 'choose':
          say(docId, {
            from: 'lumina',
            text: turn.text,
            choices: turn.choices.map((choice) => ({ ...choice, command })),
          });
          return;
        case 'confirm': {
          const mask = turn.pending.selectionMask;
          const hasArea = mask.some((v) => v > 0);
          setTabs((tabs) =>
            tabs.map((t) =>
              t.id === docId
                ? { ...t, selection: hasArea ? combineSelections(null, mask, t.width, t.height, 'replace') : null }
                : t
            )
          );
          setPending({ docId, action: turn.pending });
          onAskForArea();
          say(docId, { from: 'lumina', text: turn.text });
        }
      }
    },
    [changeDoc, commitEdit, onAskForArea, onRedo, onUndo, say, setTabs]
  );

  const run = useCallback(
    async (command: string, work: (context: ConversationContext) => Promise<Turn>) => {
      if (!doc) return;
      const layer = editableLayer(doc);
      if (!layer) {
        say(doc.id, { from: 'lumina', text: 'Open a photo first.', isError: true });
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setStage('Reading your request');
      try {
        const visualContext = await getOrAnalyzeVisualContext(
          doc.id,
          getLayerStateSignature(doc, layer.id),
          getWorkingLayerCanvas(doc, layer),
          controller.signal
        );
        const turn = await work({
          doc,
          layer,
          visualContext,
          useLanguageModel,
          inpaintMode,
          signal: controller.signal,
          onStage: setStage,
        });
        if (!controller.signal.aborted) apply(turn, doc, command);
      } catch (err) {
        if (!controller.signal.aborted) {
          say(doc.id, { from: 'lumina', text: err instanceof Error ? err.message : 'That edit failed.', isError: true });
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setStage(null);
        }
      }
    },
    [apply, doc, inpaintMode, say, useLanguageModel]
  );

  const submit = useCallback(
    (command: string) => {
      const text = command.trim();
      if (!text || !doc) return;
      setReview(null);
      say(doc.id, { from: 'you', text });
      // A new request replaces one that was still waiting for confirmation.
      if (pendingAction) {
        setPending(null);
        clearSelection(doc.id);
        void run(text, (context) => runCommand(text, { ...context, doc: { ...context.doc, selection: null } }));
        return;
      }
      void run(text, (context) => runCommand(text, context));
    },
    [clearSelection, doc, pendingAction, run, say]
  );

  const choose = useCallback(
    (choice: NonNullable<ChatMessage['choices']>[number]) => {
      if (!doc) return;
      setReview(null);
      say(doc.id, { from: 'you', text: choice.label });
      void run(choice.command, (context) => executePlan(choice.command, choice.plan, context));
    },
    [doc, run, say]
  );

  const applyReview = () => {
    if (!doc || !activeReview) return;
    setReview(null);
    commitEdit(activeReview.edit, doc);
  };

  const cancelReview = () => {
    if (!doc || !activeReview) return;
    setReview(null);
    say(doc.id, { from: 'lumina', text: 'Cancelled. Nothing changed.' });
  };

  const toggleReviewArea = () => setReview((current) => current && { ...current, showArea: !current.showArea });

  const perform = useCallback(() => {
    if (!pendingAction) return;
    const action = pendingAction;
    setPending(null);
    void run(action.command, (context) => confirmPending(action, context));
  }, [pendingAction, run]);

  // Asked in the chat, not with a browser pop-up, which some browsers cancel unseen.
  const confirm = useCallback(() => {
    if (!doc || !pendingAction) return;
    const generating = pendingAction.type === 'generate';
    const localWatercolor = generating && isLocalWatercolor(pendingAction.kind, pendingAction.prompt);
    const answer = sessionStorage.getItem(GPU_CONSENT_KEY);
    // A removal can be done here, so "no" is remembered; new content asks again.
    if (remoteGpu && !localWatercolor && answer !== 'yes' && (generating || answer === null)) {
      setAsked(pendingAction);
      say(doc.id, {
        from: 'lumina',
        text:
          'Send the part of the photo being edited to the GPU service you configured (for example Kaggle or Colab)?' +
          (generating ? '' : ' If not, the removal runs on this computer.'),
      });
      return;
    }
    perform();
  }, [doc, pendingAction, remoteGpu, perform, say]);

  const answerGpu = useCallback(
    (agreed: boolean) => {
      if (!doc || !pendingAction) return;
      sessionStorage.setItem(GPU_CONSENT_KEY, agreed ? 'yes' : 'no');
      setAsked(null);
      if (!agreed && pendingAction.type === 'generate') {
        say(doc.id, { from: 'lumina', text: 'Nothing was sent. Creating new content needs the GPU service.' });
        return;
      }
      perform();
    },
    [doc, pendingAction, perform, say]
  );

  const cancelPending = useCallback(() => {
    if (!doc) return;
    setPending(null);
    clearSelection(doc.id);
    say(doc.id, { from: 'lumina', text: 'Cancelled. Nothing changed.' });
  }, [clearSelection, doc, say]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStage(null);
    if (doc) say(doc.id, { from: 'lumina', text: 'Stopped. Nothing changed.' });
  }, [doc, say]);

  const undoEdit = useCallback(
    (opIds: string[]) => {
      if (!doc) return;
      changeDoc(doc.id, 'Undo edit', (current) => ({
        ...current,
        aiOperations: (current.aiOperations ?? []).filter((o) => !opIds.includes(o.id)),
      }));
    },
    [changeDoc, doc]
  );

  const changeEdit = useCallback(
    (opId: string, change: (op: AiEditOperation) => AiEditOperation, label?: string) => {
      if (!doc) return;
      setTabs((tabs) =>
        tabs.map((t) => {
          if (t.id !== doc.id) return t;
          const next = { ...t, aiOperations: (t.aiOperations ?? []).map((o) => (o.id === opId ? change(o) : o)) };
          return label ? pushHistory(next, label) : next;
        })
      );
    },
    [doc, setTabs]
  );

  /** Records the edits made since the last history step, e.g. when a slider is let go. */
  const commitChange = useCallback(
    (label: string) => {
      if (!doc) return;
      setTabs((tabs) => tabs.map((t) => (t.id === doc.id ? pushHistory(t, label) : t)));
    },
    [doc, setTabs]
  );

  const strengthen = useCallback(
    (opIds: string[], multiplier: number) => {
      for (const id of opIds) {
        changeEdit(
          id,
          (op) =>
            op.opacity !== undefined
              ? { ...op, opacity: Math.max(0.1, Math.min(1, op.opacity * multiplier)) }
              : scaleIntensity(op, multiplier),
          multiplier < 1 ? 'Less' : 'More'
        );
      }
    },
    [changeEdit]
  );

  return {
    messages,
    stage,
    pending: pendingAction,
    reviewDoc,
    showingReviewArea: activeReview?.showArea ?? false,
    applyReview,
    cancelReview,
    toggleReviewArea,
    removalArea,
    clearSelection,
    lastOpId,
    submit,
    choose,
    confirm,
    askingGpu,
    answerGpu,
    cancelPending,
    cancel,
    undoEdit,
    changeEdit,
    commitChange,
    strengthen,
  };
}

export type Conversation = ReturnType<typeof useConversation>;
