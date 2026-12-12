import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AdjustmentsPanel } from './components/AdjustmentsPanel';
import { CanvasViewport, CropRect } from './components/CanvasViewport';
import { ColorPanel } from './components/ColorPanel';
import { ConversationalPanel, ConversationalStage } from './components/ConversationalPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { LayersPanel } from './components/LayersPanel';
import { LeftToolbar } from './components/LeftToolbar';
import { NewDocModal, ProjectsModal, ProjectSummaryItem } from './components/Modals';
import { SmartRemovePanel } from './components/SmartRemovePanel';
import { TopBar } from './components/TopBar';
import {
  cloneCanvas,
  compositeDocument,
  generateLayerThumbnail,
  getLayerStateSignature,
  getWorkingLayerCanvas,
} from './engine/compositor';
import { applyHistoryIndex, createSnapshot, pushHistory, replaceAiOperation } from './engine/history';
import { createLayerMask, cropLayerMask, invertMaskCanvas } from './engine/masking';
import {
  deserializeDocument,
  exportAiDisclosureJson,
  exportDocumentAsImage,
  serializeDocument,
} from './engine/projectSerializer';
import { combineSelections, featherMaskInPlace, invertSelection, selectAllMask } from './engine/selection';
import {
  cleanupMask,
  createMaskPreviewDataUrl,
  morphMask,
  runSmartRemovePipeline,
  validateMaskForInpaint,
} from './engine/smartRemove';
import { executeAiEditorCommands, planAiEditorActions } from './engine/aiActionPlanner';
import {
  alignLayerInDoc,
  createTextLayerInDoc,
  flipDocumentInDoc,
  resetLayerTransformInDoc,
  resizeDocumentInDoc,
  rotateDocumentInDoc,
  transformLayerInDoc,
  updateTextLayerInDoc,
} from './engine/editorActions';
import { planConversationalOperations, replaceRelightMask } from './engine/operationPlanner';
import { combineRegionMasks, resolveRegionToMask } from './engine/regionResolver';
import {
  fetchProvidersStatus,
  fetchSlmStatus,
  ProviderStatusResponse,
  setAiProviderMode,
  SlmStatus,
  tryParseWithSlm,
} from './engine/slmClient';
import {
  answerVisualQuestion,
  getOrAnalyzeVisualContext,
  isVisualQuestion,
  VisualContext,
} from './engine/visualContext';
import {
  actualSizeViewport,
  fitToScreenViewport,
  isEditableElement,
  zoomAtCenter,
} from './engine/viewport';
import {
  AiEditOperation,
  BasicAdjustments,
  BlendMode,
  BrushSettings,
  ConversationalSubOperation,
  DEFAULT_ADJUSTMENTS,
  DocumentTab,
  InpaintMode,
  Layer,
  SelectionMode,
  SmartRemoveStage,
  ToolId,
} from './engine/types';

function createStarterDocument(): DocumentTab {
  const width = 1000;
  const height = 660;

  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = width;
  bgCanvas.height = height;
  const ctx = bgCanvas.getContext('2d')!;

  // Rich procedural sunset landscape so adjustments, selections & masks are immediately demonstrable
  const sky = ctx.createLinearGradient(0, 0, 0, height * 0.65);
  sky.addColorStop(0, '#0f172a');
  sky.addColorStop(0.45, '#3b2d66');
  sky.addColorStop(0.8, '#c2593f');
  sky.addColorStop(1, '#f59e0b');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  // Sun glow
  const sun = ctx.createRadialGradient(width * 0.62, height * 0.44, 10, width * 0.62, height * 0.44, 180);
  sun.addColorStop(0, 'rgba(254,243,199,0.95)');
  sun.addColorStop(0.3, 'rgba(251,191,36,0.5)');
  sun.addColorStop(1, 'rgba(251,191,36,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, width, height);

  // Distant mountain ridge
  ctx.fillStyle = '#1e1b4b';
  ctx.beginPath();
  ctx.moveTo(0, height * 0.65);
  ctx.lineTo(180, height * 0.46);
  ctx.lineTo(360, height * 0.58);
  ctx.lineTo(560, height * 0.42);
  ctx.lineTo(790, height * 0.56);
  ctx.lineTo(width, height * 0.48);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  // Foreground ridge
  ctx.fillStyle = '#090d16';
  ctx.beginPath();
  ctx.moveTo(0, height * 0.76);
  ctx.lineTo(260, height * 0.62);
  ctx.lineTo(520, height * 0.74);
  ctx.lineTo(820, height * 0.6);
  ctx.lineTo(width, height * 0.72);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  const bgLayer: Layer = {
    id: crypto.randomUUID(),
    name: 'Background Landscape',
    type: 'raster',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x: 0,
    y: 0,
    width,
    height,
    canvas: bgCanvas,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
  };
  bgLayer.thumbnailUrl = generateLayerThumbnail(bgLayer);

  const doc: DocumentTab = {
    id: crypto.randomUUID(),
    name: 'Sample Landscape.lumina',
    width,
    height,
    layers: [bgLayer],
    activeLayerId: bgLayer.id,
    selection: null,
    history: [],
    historyIndex: -1,
    zoom: 0.75,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: true,
    snapToGrid: false,
    beforeAfter: false,
    beforeAfterSplit: 50,
    dirty: false,
  };

  const initialSnap = createSnapshot(doc);
  doc.history = [
    {
      id: crypto.randomUUID(),
      label: 'Open Document',
      timestamp: Date.now(),
      snapshot: initialSnap,
    },
  ];
  doc.historyIndex = 0;
  return doc;
}

export default function App() {
  const [tabs, setTabs] = useState<DocumentTab[]>(() => [createStarterDocument()]);
  const [activeTabId, setActiveTabId] = useState<string>(() => tabs[0].id);
  const [activeTool, setActiveTool] = useState<ToolId>('move');
  const [editingMask, setEditingMask] = useState(false);

  const [selectionMode, setSelectionMode] = useState<SelectionMode>('replace');
  const [selectionFeather, setSelectionFeather] = useState(0);
  const [wandTolerance, setWandTolerance] = useState(28);
  const [wandContiguous, setWandContiguous] = useState(true);

  const [foregroundColor, setForegroundColor] = useState('#ffffff');
  const [backgroundColor, setBackgroundColor] = useState('#000000');
  const [recentColors, setRecentColors] = useState<string[]>(['#ffffff', '#000000', '#3b82f6', '#f59e0b']);

  const [brush, setBrush] = useState<BrushSettings>({
    size: 28,
    hardness: 75,
    opacity: 100,
    flow: 100,
    color: '#ffffff',
  });

  const [cropAspect, setCropAspect] = useState('free');
  const [pendingCrop, setPendingCrop] = useState<CropRect | null>(null);

  const [rightTab, setRightTab] = useState<'layers' | 'adjustments' | 'ai' | 'history' | 'color'>('layers');
  const [showNewModal, setShowNewModal] = useState(false);
  const [showResizeModal, setShowResizeModal] = useState(false);
  const [resizeWidth, setResizeWidth] = useState(1280);
  const [resizeHeight, setResizeHeight] = useState(720);
  const [resizeKeepAspect, setResizeKeepAspect] = useState(true);
  const [maintainAspectRatio, setMaintainAspectRatio] = useState(true);
  const [showProjectsModal, setShowProjectsModal] = useState(false);
  const [savedProjects, setSavedProjects] = useState<ProjectSummaryItem[]>([]);
  const [autosaveStatus, setAutosaveStatus] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  // Smart Remove AI workflow state
  const [aiSubTab, setAiSubTab] = useState<'conversational' | 'smart-remove'>('conversational');
  const [inpaintMode, setInpaintMode] = useState<InpaintMode>('balanced');
  const [srMaskParameters, setSrMaskParameters] = useState<AiEditOperation['parameters']>({
    dilation: 6, feather: 4, includeShadow: false,
  });
  const [srRefinement, setSrRefinement] = useState<{
    docId: string;
    operationId: string;
    parameters: AiEditOperation['parameters'];
    mode: AiEditOperation['processingMode'];
  } | null>(null);
  const [srVariantCount, setSrVariantCount] = useState(3);
  const [srConfidence, setSrConfidence] = useState<number | null>(null);
  const [srMethod, setSrMethod] = useState('Manual / Selection Mask');
  const [srProcessing, setSrProcessing] = useState(false);
  const [srSegmenting, setSrSegmenting] = useState(false);
  const [srStage, setSrStage] = useState<SmartRemoveStage>('idle');
  const [guided, setGuided] = useState<{ names: string[]; first: DocumentTab['selection'] } | null>(null);
  const [srShowMaskOverlay, setSrShowMaskOverlay] = useState(false);
  const [srOriginalAiMask, setSrOriginalAiMask] = useState<Uint8Array | null>(null);
  const [srProgressPct, setSrProgressPct] = useState(0);
  const [srProgressStage, setSrProgressStage] = useState('');
  const [srError, setSrError] = useState<string | null>(null);
  const srAbortRef = useRef<AbortController | null>(null);
  const srSegAbortRef = useRef<AbortController | null>(null);

  // Conversational AI Relighting & Adjustments state
  const [slmStatus, setSlmStatus] = useState<SlmStatus | null>(null);
  const [providerStatus, setProviderStatus] = useState<ProviderStatusResponse | null>(null);
  const [visualContext, setVisualContext] = useState<VisualContext | null>(null);
  const [convStage, setConvStage] = useState<ConversationalStage>('idle');
  const [convClarification, setConvClarification] = useState<string | null>(null);
  const [convAnswer, setConvAnswer] = useState<string | null>(null);
  const [convError, setConvError] = useState<string | null>(null);
  const [convPendingOpId, setConvPendingOpId] = useState<string | null>(null);
  const [benchmarkEnabled, setBenchmarkEnabled] = useState(false);
  const relightMeasurementRef = useRef<{ op: AiEditOperation; processingTimeMs: number } | null>(null);
  const onRelightMeasured = useCallback((op: AiEditOperation, processingTimeMs: number) => {
    relightMeasurementRef.current = { op, processingTimeMs };
  }, []);
  const [relightDraft, setRelightDraft] = useState<{
    docId: string;
    opId: string;
    subId?: string;
    original: Uint8Array;
    mask: Uint8Array;
  } | null>(null);
  const convAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    fetchSlmStatus().then(setSlmStatus);
    fetchProvidersStatus().then(setProviderStatus);
    fetch('/api/benchmarks/status')
      .then(async (response) => {
        if (response.ok) setBenchmarkEnabled((await response.json()).enabled === true);
      })
      .catch(() => {});
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const addLayerInputRef = useRef<HTMLInputElement>(null);

  const activeDoc = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const acceptRelightMeasurement = (op: AiEditOperation, action: 'apply' | 'refine-mask'): number | undefined => {
    const measurement = relightMeasurementRef.current;
    if (!activeDoc || measurement?.op !== op) return;
    relightMeasurementRef.current = null;
    const processingTimeMs = Math.round(measurement.processingTimeMs * 100) / 100;
    const executionType = op.conversational?.executionType;
    if (benchmarkEnabled && (executionType === 'parametric' || executionType === 'ai-assisted')) {
      void fetch('/api/benchmarks/relight', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, executionType, processingTimeMs, resolution: { width: activeDoc.width, height: activeDoc.height },
        }),
      }).catch(() => {});
    }
    return processingTimeMs;
  };
  useEffect(() => {
    setRelightDraft(null);
  }, [activeDoc?.id, activeDoc?.width, activeDoc?.height]);

  const relightPreview = useMemo(() => {
    if (!activeDoc || !relightDraft || relightDraft.docId !== activeDoc.id || convPendingOpId ||
        rightTab !== 'ai' || aiSubTab !== 'conversational') return null;
    const op = activeDoc.aiOperations?.find((item) => item.id === relightDraft.opId);
    if (!op || !activeDoc.layers.some((layer) => layer.id === op.targetLayerId)) return null;
    const sub = op.conversational?.subOperations?.find((item) => item.id === relightDraft.subId);
    const maskSource = relightDraft.subId ? sub?.maskData : op.maskData;
    if (maskSource !== relightDraft.original || maskSource.length !== activeDoc.width * activeDoc.height) return null;

    const { mask } = relightDraft;
    const { width, height } = activeDoc;
    const selection = combineSelections(null, mask, width, height, 'replace');
    const changed = mask !== maskSource && mask.some((value, i) => value !== maskSource[i]);
    const result = changed ? replaceRelightMask(op, relightDraft.subId, {
      maskData: mask,
      maskPreviewUrl: createMaskPreviewDataUrl(mask, width, height),
      maskAreaPercent: validateMaskForInpaint(mask, width, height).areaPercent,
      segmentationMethod: 'Refined Region Mask',
    }) : op;
    return {
      source: op,
      result,
      subLabel: sub?.label,
      canApply: selection !== null && result !== op,
      doc: { ...replaceAiOperation(activeDoc, op.id, result), selection },
    };
  }, [activeDoc, relightDraft, convPendingOpId, rightTab, aiSubTab]);
  const measuredRelightOpId = convPendingOpId ?? (relightPreview?.canApply ? relightPreview.result.id : undefined);
  useEffect(() => {
    if (!measuredRelightOpId) relightMeasurementRef.current = null;
  }, [measuredRelightOpId]);
  useEffect(() => {
    setGuided(null);
    srSegAbortRef.current?.abort();
    setSrSegmenting(false);
  }, [activeTabId, activeDoc?.activeLayerId, activeDoc?.width, activeDoc?.height]);

  const activeSrRefinement = srRefinement?.docId === activeDoc?.id ? srRefinement : null;
  const srPanelParameters = activeSrRefinement?.parameters ?? srMaskParameters;
  const srPanelMode = activeSrRefinement?.mode ?? inpaintMode;
  const updateSrPanelParameters = (patch: Partial<AiEditOperation['parameters']>) => {
    if (activeSrRefinement) {
      setSrRefinement((current) => current && { ...current, parameters: { ...current.parameters, ...patch } });
    } else {
      setSrMaskParameters((current) => ({ ...current, ...patch }));
    }
  };

  // Reset transient per-view state when switching document tabs
  useEffect(() => {
    setPendingCrop(null);
    setSrError(null);
    setConvError(null);
    setConvClarification(null);
    setConvAnswer(null);
    setVisualContext(null);
    setSrOriginalAiMask(null);
    setSrRefinement(null);
  }, [activeTabId]);

  // Keep brush color synced with foregroundColor
  useEffect(() => {
    setBrush((b) => ({ ...b, color: foregroundColor }));
  }, [foregroundColor]);

  const updateActiveDoc = useCallback(
    (updater: (doc: DocumentTab) => DocumentTab, historyLabel?: string) => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== activeTabId) return t;
          const updated = updater(t);
          if (historyLabel) {
            return pushHistory(updated, historyLabel);
          }
          return updated;
        })
      );
    },
    [activeTabId]
  );

  const handleUndo = useCallback(() => {
    if (!activeDoc || activeDoc.historyIndex <= 0) return;
    setTabs((prev) =>
      prev.map((t) => (t.id === activeDoc.id ? applyHistoryIndex(t, t.historyIndex - 1) : t))
    );
  }, [activeDoc]);

  const handleRedo = useCallback(() => {
    if (!activeDoc || activeDoc.historyIndex >= activeDoc.history.length - 1) return;
    setTabs((prev) =>
      prev.map((t) => (t.id === activeDoc.id ? applyHistoryIndex(t, t.historyIndex + 1) : t))
    );
  }, [activeDoc]);

  const handleSaveProject = useCallback(async () => {
    if (!activeDoc) return;
    try {
      setAutosaveStatus('Saving...');
      const payload = {
        id: activeDoc.projectId,
        name: activeDoc.name,
        width: activeDoc.width,
        height: activeDoc.height,
        document: serializeDocument(activeDoc),
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify({ version: 1, document: payload.document })], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = activeDoc.name.replace(/\.lumina$/i, '') + '.lumina';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Save failed');
      const data = await res.json();
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeDoc.id ? { ...t, projectId: data.project.id, dirty: t !== activeDoc && t.dirty } : t
        )
      );
      setAutosaveStatus(`Saved at ${new Date().toLocaleTimeString()}`);
    } catch {
      setAutosaveStatus('Session save failed. Check the project download.');
    }
  }, [activeDoc]);

  // Periodic autosave if project already has a backend projectId and is dirty
  useEffect(() => {
    const timer = setInterval(async () => {
      if (!activeDoc || !activeDoc.projectId || !activeDoc.dirty) return;
      try {
        const res = await fetch(`/api/projects/${activeDoc.projectId}/autosave`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: activeDoc.name,
            width: activeDoc.width,
            height: activeDoc.height,
            document: serializeDocument(activeDoc),
          }),
        });
        if (res.ok) {
          setTabs((prev) =>
            prev.map((t) => (t === activeDoc ? { ...t, dirty: false } : t))
          );
          setAutosaveStatus(`Autosaved ${new Date().toLocaleTimeString()}`);
        } else if (res.status === 404) {
          setTabs(prev => prev.map(tab => tab.id === activeDoc.id && tab.projectId === activeDoc.projectId
            ? { ...tab, projectId: undefined } : tab));
          setAutosaveStatus('Session expired. Save to download a copy and start a new session.');
        }
      } catch {
        // Ignore silent autosave failure if backend isn't running
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [activeDoc]);

  const handleFitScreen = useCallback(() => {
    if (!activeDoc) return;
    const el = document.querySelector('[data-testid="canvas-viewport"]') as HTMLElement | null;
    const vw = el?.clientWidth || 800;
    const vh = el?.clientHeight || 600;
    const next = fitToScreenViewport(activeDoc.width, activeDoc.height, vw, vh);
    updateActiveDoc((d) => ({ ...d, zoom: next.zoom, panX: next.panX, panY: next.panY }));
  }, [activeDoc, updateActiveDoc]);

  const handleActualSize = useCallback(() => {
    if (!activeDoc) return;
    const next = actualSizeViewport();
    updateActiveDoc((d) => ({ ...d, zoom: next.zoom, panX: next.panX, panY: next.panY }));
  }, [activeDoc, updateActiveDoc]);

  const handleZoomStep = useCallback(
    (factor: number) => {
      if (!activeDoc) return;
      updateActiveDoc((d) => {
        const next = zoomAtCenter({ zoom: d.zoom, panX: d.panX, panY: d.panY }, d.zoom * factor);
        return { ...d, zoom: next.zoom, panX: next.panX, panY: next.panY };
      });
    },
    [activeDoc, updateActiveDoc]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(e.target)) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveProject();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && activeDoc) {
        e.preventDefault();
        updateActiveDoc(
          (d) => ({ ...d, selection: selectAllMask(d.width, d.height) }),
          'Select All'
        );
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && activeDoc) {
        e.preventDefault();
        updateActiveDoc((d) => ({ ...d, selection: null }), 'Deselect');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i' && activeDoc?.selection) {
        e.preventDefault();
        updateActiveDoc(
          (d) => ({ ...d, selection: d.selection ? invertSelection(d.selection) : null }),
          'Invert Selection'
        );
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+') && activeDoc) {
        e.preventDefault();
        handleZoomStep(1.2);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '-' && activeDoc) {
        e.preventDefault();
        handleZoomStep(1 / 1.2);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '0' && activeDoc) {
        e.preventDefault();
        handleFitScreen();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === '1' && activeDoc) {
        e.preventDefault();
        handleActualSize();
        return;
      }

      const k = e.key.toLowerCase();
      if (e.key === 'Escape') {
        setActiveTool('none');
        setSrRefinement(null);
        if (activeDoc?.selection) {
          updateActiveDoc((d) => ({ ...d, selection: null }), 'Deselect');
        }
        return;
      }
      if (k === 'v') setActiveTool('move');
      else if (k === 'm') setActiveTool(e.shiftKey ? 'marquee-ellipse' : 'marquee-rect');
      else if (k === 'l') setActiveTool(e.shiftKey ? 'polygonal-lasso' : 'lasso');
      else if (k === 'w') setActiveTool('magic-wand');
      else if (k === 'r') {
        setActiveTool('smart-remove');
        setRightTab('ai');
        setAiSubTab('smart-remove');
      } else if (k === 'b') setActiveTool('brush');
      else if (k === 'e') setActiveTool('eraser');
      else if (k === 'k') setActiveTool('mask-brush');
      else if (k === 'c') setActiveTool('crop');
      else if (k === 'i') setActiveTool('eyedropper');
      else if (k === 'h') setActiveTool('hand');
      else if (k === 'z') setActiveTool('zoom');
      else if (k === 'x') {
        setForegroundColor(backgroundColor);
        setBackgroundColor(foregroundColor);
      } else if (k === 'd') {
        setForegroundColor('#ffffff');
        setBackgroundColor('#000000');
      } else if (k === '\\' && activeDoc) {
        updateActiveDoc((d) => ({ ...d, beforeAfter: !d.beforeAfter }));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDoc,
    backgroundColor,
    foregroundColor,
    handleActualSize,
    handleFitScreen,
    handleRedo,
    handleSaveProject,
    handleUndo,
    handleZoomStep,
    updateActiveDoc,
  ]);

  async function openSavedDocument(serialized: Parameters<typeof deserializeDocument>[0], projectId?: string) {
    const loaded = await deserializeDocument(serialized, projectId);
    loaded.history = [
      {
        id: crypto.randomUUID(),
        label: 'Loaded Project',
        timestamp: Date.now(),
        snapshot: createSnapshot(loaded),
      },
    ];
    loaded.historyIndex = 0;
    loaded.zoom = Math.min(1, 700 / Math.max(loaded.width, loaded.height));
    setTabs((prev) => [...prev, loaded]);
    setActiveTabId(loaded.id);
    setShowProjectsModal(false);
  }

  const handleOpenImageFiles = (files: FileList) => {
    setImportError(null);
    Array.from(files).forEach((file) => {
      if (/\.(lumina|json)$/i.test(file.name)) {
        void (async () => {
          const saved = JSON.parse(await file.text());
          await openSavedDocument(saved.document);
        })().catch(() => setImportError('Could not open this Lumina project file.'));
        return;
      }
      if (!file.type.startsWith('image/')) {
        setImportError(`Unsupported file "${file.name}". Please open a PNG, JPEG, or WebP image.`);
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => {
        setImportError(`Failed to read "${file.name}". The file may be unreadable.`);
      };
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => {
          setImportError(`Could not decode "${file.name}". The image may be corrupted or in an unsupported format.`);
        };
        img.onload = () => {
          if (img.width <= 0 || img.height <= 0) {
            setImportError(`"${file.name}" has invalid dimensions (0x0).`);
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          canvas.getContext('2d')!.drawImage(img, 0, 0);

          const layer: Layer = {
            id: crypto.randomUUID(),
            name: file.name,
            type: 'raster',
            visible: true,
            locked: false,
            opacity: 100,
            fill: 100,
            blendMode: 'normal',
            x: 0,
            y: 0,
            width: img.width,
            height: img.height,
            canvas,
            adjustments: { ...DEFAULT_ADJUSTMENTS },
            parentId: null,
          };
          layer.thumbnailUrl = generateLayerThumbnail(layer);

          const viewport = document.querySelector<HTMLElement>('[data-testid="canvas-viewport"]');
          const fitZoom = viewport?.clientWidth && viewport.clientHeight
            ? fitToScreenViewport(img.width, img.height, viewport.clientWidth, viewport.clientHeight).zoom
            : 1;

          // Always open images as a new document tab with correct dimensions
          const newDoc: DocumentTab = {
            id: crypto.randomUUID(),
            name: file.name,
            width: img.width,
            height: img.height,
            layers: [layer],
            activeLayerId: layer.id,
            selection: null,
            history: [],
            historyIndex: -1,
            zoom: Math.min(1, fitZoom, 700 / Math.max(img.width, img.height)),
            panX: 0,
            panY: 0,
            showGrid: false,
            showRulers: true,
            snapToGrid: false,
            beforeAfter: false,
            beforeAfterSplit: 50,
            dirty: false,
          };
          newDoc.history = [
            {
              id: crypto.randomUUID(),
              label: `Open ${file.name}`,
              timestamp: Date.now(),
              snapshot: createSnapshot(newDoc),
            },
          ];
          newDoc.historyIndex = 0;
          setTabs((prev) => [...prev, newDoc]);
          setActiveTabId(newDoc.id);
        };
        img.src = reader.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  const handleAddImageLayerFiles = (files: FileList) => {
    if (!activeDoc) return;
    setImportError(null);
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) {
        setImportError(`Unsupported file "${file.name}". Please select a PNG, JPEG, or WebP image.`);
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => setImportError(`Failed to read "${file.name}".`);
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => setImportError(`Could not decode "${file.name}".`);
        img.onload = () => {
          if (img.width <= 0 || img.height <= 0) return;
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          canvas.getContext('2d')!.drawImage(img, 0, 0);

          const fitScale = Math.min(1, (activeDoc.width * 0.85) / img.width, (activeDoc.height * 0.85) / img.height);
          const w = Math.max(16, Math.round(img.width * fitScale));
          const h = Math.max(16, Math.round(img.height * fitScale));

          const newLayer: Layer = {
            id: crypto.randomUUID(),
            name: file.name.replace(/\.[^.]+$/, ''),
            type: 'raster',
            visible: true,
            locked: false,
            opacity: 100,
            fill: 100,
            blendMode: 'normal',
            x: Math.round((activeDoc.width - w) / 2),
            y: Math.round((activeDoc.height - h) / 2),
            width: w,
            height: h,
            rotation: 0,
            scaleX: Number((w / img.width).toFixed(3)),
            scaleY: Number((h / img.height).toFixed(3)),
            canvas,
            adjustments: { ...DEFAULT_ADJUSTMENTS },
            parentId: null,
          };
          newLayer.thumbnailUrl = generateLayerThumbnail(newLayer);
          updateActiveDoc(
            (d) => ({
              ...d,
              layers: [newLayer, ...d.layers],
              activeLayerId: newLayer.id,
            }),
            `Add Layer: ${newLayer.name}`
          );
          setActiveTool('move');
        };
        img.src = reader.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  const handleCreateNewDoc = (name: string, width: number, height: number, bg: string) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    if (bg !== 'transparent') {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }

    const layer: Layer = {
      id: crypto.randomUUID(),
      name: 'Background',
      type: 'raster',
      visible: true,
      locked: false,
      opacity: 100,
      fill: 100,
      blendMode: 'normal',
      x: 0,
      y: 0,
      width,
      height,
      canvas,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      parentId: null,
    };
    layer.thumbnailUrl = generateLayerThumbnail(layer);

    const newDoc: DocumentTab = {
      id: crypto.randomUUID(),
      name,
      width,
      height,
      layers: [layer],
      activeLayerId: layer.id,
      selection: null,
      history: [],
      historyIndex: -1,
      zoom: Math.min(1, 700 / Math.max(width, height)),
      panX: 0,
      panY: 0,
      showGrid: false,
      showRulers: true,
      snapToGrid: false,
      beforeAfter: false,
      beforeAfterSplit: 50,
      dirty: false,
    };
    newDoc.history = [
      {
        id: crypto.randomUUID(),
        label: 'New Document',
        timestamp: Date.now(),
        snapshot: createSnapshot(newDoc),
      },
    ];
    newDoc.historyIndex = 0;
    setTabs((prev) => [...prev, newDoc]);
    setActiveTabId(newDoc.id);
    setShowNewModal(false);
  };

  const handleOpenProjectsModal = async () => {
    try {
      const res = await fetch('/api/projects');
      if (res.ok) {
        const data = await res.json();
        setSavedProjects(data.projects || []);
      }
    } catch {
      setSavedProjects([]);
    }
    setShowProjectsModal(true);
  };

  const handleLoadProject = async (id: string) => {
    try {
      const res = await fetch(`/api/projects/${id}`);
      if (!res.ok) return;
      const data = await res.json();
      await openSavedDocument(data.project.document, data.project.id);
    } catch {
      // ignore
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      const response = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Delete failed');
      setSavedProjects((prev) => prev.filter((p) => p.id !== id));
    } catch {
      setAutosaveStatus('Could not delete project');
    }
  };

  const handleApplyCrop = () => {
    if (!activeDoc || !pendingCrop) return;
    const { x, y, width, height } = pendingCrop;
    updateActiveDoc((d) => {
      const nextLayers = d.layers.map((l) => {
        const mask = l.mask && cropLayerMask(l.mask, x, y, width, height);
        if (l.type === 'raster' && l.canvas) {
          const cropped = document.createElement('canvas');
          cropped.width = width;
          cropped.height = height;
          cropped.getContext('2d')!.drawImage(l.canvas, l.x - x, l.y - y);
          const nextLayer: Layer = {
            ...l,
            x: 0,
            y: 0,
            width,
            height,
            canvas: cropped,
            mask,
          };
          nextLayer.thumbnailUrl = generateLayerThumbnail(nextLayer);
          return nextLayer;
        }
        return { ...l, width, height, mask };
      });
      const cropMaskBytes = (src: Uint8Array, oldW: number, oldH: number): Uint8Array => {
        const out = new Uint8Array(width * height);
        for (let ny = 0; ny < height; ny++) {
          const oy = y + ny;
          if (oy < 0 || oy >= oldH) continue;
          for (let nx = 0; nx < width; nx++) {
            const ox = x + nx;
            if (ox < 0 || ox >= oldW) continue;
            out[ny * width + nx] = src[oy * oldW + ox];
          }
        }
        return out;
      };
      const nextAiOps = (d.aiOperations ?? []).map((op) => {
        const croppedMask = op.maskData.length === d.width * d.height ? cropMaskBytes(op.maskData, d.width, d.height) : op.maskData;
        return {
          ...op,
          region: { ...op.region, x: op.region.x - x, y: op.region.y - y },
          maskData: croppedMask,
          maskAreaPercent: validateMaskForInpaint(croppedMask, width, height).areaPercent,
          maskPreviewUrl: createMaskPreviewDataUrl(croppedMask, width, height),
          conversational: op.conversational
            ? {
                ...op.conversational,
                subOperations: op.conversational.subOperations?.map((sub) => {
                  const cm = sub.maskData.length === d.width * d.height ? cropMaskBytes(sub.maskData, d.width, d.height) : sub.maskData;
                  return { ...sub, maskData: cm, maskAreaPercent: validateMaskForInpaint(cm, width, height).areaPercent, maskPreviewUrl: createMaskPreviewDataUrl(cm, width, height) };
                }),
              }
            : undefined,
        };
      });
      return {
        ...d,
        width,
        height,
        layers: nextLayers,
        aiOperations: nextAiOps,
        selection: null,
      };
    }, 'Crop Canvas');
    setPendingCrop(null);
  };

  const handleMorphSelection = (delta: number) => {
    if (!activeDoc?.selection?.active) return;
    const morphed = morphMask(activeDoc.selection.mask, activeDoc.width, activeDoc.height, delta);
    const nextSel = combineSelections(null, morphed, activeDoc.width, activeDoc.height, 'replace');
    updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Refine Selection Mask');
  };

  const handleFeatherSelection = (radius: number) => {
    if (!activeDoc?.selection?.active) return;
    const feathered = new Uint8Array(activeDoc.selection.mask);
    featherMaskInPlace(feathered, activeDoc.width, activeDoc.height, radius);
    const nextSel = combineSelections(null, feathered, activeDoc.width, activeDoc.height, 'replace');
    updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Feather Selection Mask');
  };

  const handleCleanupSelection = () => {
    if (!activeDoc?.selection?.active) return;
    const cleaned = cleanupMask(activeDoc.selection.mask, activeDoc.width, activeDoc.height);
    const nextSel = combineSelections(null, cleaned, activeDoc.width, activeDoc.height, 'replace');
    updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Cleanup Selection Mask');
  };

  const handleFlipLayer = (axis: 'h' | 'v') => {
    if (!activeDoc) return;
    updateActiveDoc((d) => {
      const nextLayers = d.layers.map((l) => {
        if (l.id !== d.activeLayerId || !l.canvas) return l;
        const c = document.createElement('canvas');
        c.width = l.canvas.width;
        c.height = l.canvas.height;
        const ctx = c.getContext('2d')!;
        ctx.save();
        ctx.translate(axis === 'h' ? c.width : 0, axis === 'v' ? c.height : 0);
        ctx.scale(axis === 'h' ? -1 : 1, axis === 'v' ? -1 : 1);
        ctx.drawImage(l.canvas, 0, 0);
        ctx.restore();
        const nl = { ...l, canvas: c };
        nl.thumbnailUrl = generateLayerThumbnail(nl);
        return nl;
      });
      return { ...d, layers: nextLayers };
    }, `Flip Layer ${axis === 'h' ? 'Horizontal' : 'Vertical'}`);
  };

  const handleRotateLayer90 = () => {
    if (!activeDoc) return;
    updateActiveDoc((d) => {
      const nextLayers = d.layers.map((l) => {
        if (l.id !== d.activeLayerId || !l.canvas) return l;
        const c = document.createElement('canvas');
        c.width = l.canvas.height;
        c.height = l.canvas.width;
        const ctx = c.getContext('2d')!;
        ctx.translate(c.width / 2, c.height / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(l.canvas, -l.canvas.width / 2, -l.canvas.height / 2);
        const nl = { ...l, width: c.width, height: c.height, canvas: c };
        nl.thumbnailUrl = generateLayerThumbnail(nl);
        return nl;
      });
      return { ...d, layers: nextLayers };
    }, 'Rotate Layer 90°');
  };

  const activeLayer = activeDoc?.layers.find((l) => l.id === activeDoc.activeLayerId);

  const pickColor = (hex: string) => {
    setForegroundColor(hex);
    setRecentColors((prev) => [hex, ...prev.filter((c) => c !== hex)].slice(0, 12));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: '100vw', height: '100vh', overflow: 'hidden' }}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.lumina,.json"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) handleOpenImageFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={addLayerInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) handleAddImageLayerFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <TopBar
        doc={activeDoc}
        activeTool={activeTool}
        selectionMode={selectionMode}
        onChangeSelectionMode={setSelectionMode}
        selectionFeather={selectionFeather}
        onChangeSelectionFeather={setSelectionFeather}
        wandTolerance={wandTolerance}
        onChangeWandTolerance={setWandTolerance}
        wandContiguous={wandContiguous}
        onChangeWandContiguous={setWandContiguous}
        brush={brush}
        onChangeBrush={(patch) => setBrush((b) => ({ ...b, ...patch }))}
        cropAspect={cropAspect}
        onChangeCropAspect={setCropAspect}
        hasPendingCrop={Boolean(pendingCrop)}
        onApplyCrop={handleApplyCrop}
        onCancelCrop={() => setPendingCrop(null)}
        onNewDoc={() => setShowNewModal(true)}
        onOpenImage={() => fileInputRef.current?.click()}
        onAddImageLayer={() => addLayerInputRef.current?.click()}
        onOpenResizeDoc={() => {
          if (activeDoc) {
            setResizeWidth(activeDoc.width);
            setResizeHeight(activeDoc.height);
            setShowResizeModal(true);
          }
        }}
        onRotateDoc={(angle) =>
          activeDoc && updateActiveDoc((d) => rotateDocumentInDoc(d, angle), `Rotate Document ${angle}°`)
        }
        onFlipDoc={(axis) =>
          activeDoc && updateActiveDoc((d) => flipDocumentInDoc(d, axis), `Flip Document ${axis.toUpperCase()}`)
        }
        maintainAspectRatio={maintainAspectRatio}
        onToggleMaintainAspect={() => setMaintainAspectRatio((v) => !v)}
        onTransformActiveLayer={(patch) =>
          activeDoc &&
          updateActiveDoc(
            (d) => transformLayerInDoc(d, d.activeLayerId, { ...patch, maintainAspectRatio }),
            'Transform Layer'
          )
        }
        onAlignActiveLayer={(align) =>
          activeDoc && updateActiveDoc((d) => alignLayerInDoc(d, d.activeLayerId, align), 'Align Layer')
        }
        onResetLayerTransform={() =>
          activeDoc && updateActiveDoc((d) => resetLayerTransformInDoc(d, d.activeLayerId), 'Reset Transform')
        }
        onUpdateActiveText={(patch) =>
          activeDoc && updateActiveDoc((d) => updateTextLayerInDoc(d, d.activeLayerId, patch), 'Edit Text')
        }
        onOpenProjects={handleOpenProjectsModal}
        onSaveProject={handleSaveProject}
        onExport={(fmt) => activeDoc && exportDocumentAsImage(activeDoc, fmt)}
        onExportDisclosure={() => activeDoc && exportAiDisclosureJson(activeDoc)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onZoomIn={() => handleZoomStep(1.2)}
        onZoomOut={() => handleZoomStep(1 / 1.2)}
        onFitScreen={handleFitScreen}
        onActualSize={handleActualSize}
        onResetView={handleFitScreen}
        onToggleGrid={() =>
          activeDoc && updateActiveDoc((d) => ({ ...d, showGrid: !d.showGrid }))
        }
        onToggleRulers={() =>
          activeDoc && updateActiveDoc((d) => ({ ...d, showRulers: !d.showRulers }))
        }
        onToggleSnap={() =>
          activeDoc && updateActiveDoc((d) => ({ ...d, snapToGrid: !d.snapToGrid }))
        }
        onToggleBeforeAfter={() =>
          activeDoc && updateActiveDoc((d) => ({ ...d, beforeAfter: !d.beforeAfter }))
        }
        onToggleFullscreen={() => {
          if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
          else document.exitFullscreen().catch(() => {});
        }}
        onSelectAll={() =>
          activeDoc &&
          updateActiveDoc((d) => ({ ...d, selection: selectAllMask(d.width, d.height) }), 'Select All')
        }
        onDeselect={() => {
          setSrRefinement(null);
          if (activeDoc) updateActiveDoc((d) => ({ ...d, selection: null }), 'Deselect');
        }}
        onInvertSelection={() =>
          activeDoc?.selection &&
          updateActiveDoc(
            (d) => ({ ...d, selection: d.selection ? invertSelection(d.selection) : null }),
            'Invert Selection'
          )
        }
        onSelectTool={setActiveTool}
        onMorphSelection={handleMorphSelection}
        onFeatherSelection={handleFeatherSelection}
        onCleanupSelection={handleCleanupSelection}
        onFlipLayer={handleFlipLayer}
        onRotateLayer90={handleRotateLayer90}
        autosaveStatus={autosaveStatus}
      />

      {importError && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 12px',
            backgroundColor: '#7f1d1d',
            color: '#fecaca',
            fontSize: 12,
            borderBottom: '1px solid #991b1b',
            flexShrink: 0,
          }}
        >
          <span>{importError}</span>
          <button
            onClick={() => setImportError(null)}
            style={{ background: 'transparent', border: 'none', color: '#fecaca', cursor: 'pointer', fontWeight: 700 }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Document Tabs Bar */}
      <div
        className="lumina-document-tabs"
        style={{
          height: 28,
          backgroundColor: '#18181b',
          borderBottom: '1px solid #27272a',
          display: 'flex',
          alignItems: 'center',
          padding: '0 8px',
          gap: 4,
          flexShrink: 0,
        }}
      >
        {tabs.map((t) => {
          const active = t.id === activeDoc?.id;
          return (
            <div
              key={t.id}
              onClick={() => setActiveTabId(t.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '3px 10px',
                borderRadius: '4px 4px 0 0',
                backgroundColor: active ? '#27272a' : 'transparent',
                color: active ? '#f4f4f5' : '#71717a',
                borderTop: active ? '2px solid #3b82f6' : '2px solid transparent',
                cursor: 'pointer',
                fontSize: 11,
              }}
            >
              <span>
                {t.name}
                {t.dirty ? ' •' : ''}
              </span>
              {tabs.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    const remaining = tabs.filter((x) => x.id !== t.id);
                    setTabs(remaining);
                    if (activeTabId === t.id && remaining[0]) setActiveTabId(remaining[0].id);
                  }}
                  style={{ background: 'none', border: 'none', color: '#71717a', cursor: 'pointer', padding: 0 }}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Main Workspace */}
      <div className="lumina-workspace">
        <LeftToolbar
          activeTool={activeTool}
          onSelectTool={(tool) => {
            if (tool !== 'hand' && tool !== 'zoom') setRelightDraft(null);
            setActiveTool(tool);
            if (tool === 'smart-remove') {
              setRightTab('ai');
              setAiSubTab('smart-remove');
            }
          }}
          foregroundColor={foregroundColor}
          backgroundColor={backgroundColor}
          onChangeForeground={pickColor}
          onChangeBackground={setBackgroundColor}
          onSwapColors={() => {
            setForegroundColor(backgroundColor);
            setBackgroundColor(foregroundColor);
          }}
          onResetColors={() => {
            setForegroundColor('#ffffff');
            setBackgroundColor('#000000');
          }}
        />

        {activeDoc ? (
          <CanvasViewport
            doc={relightPreview?.doc ?? activeDoc}
            measuredRelightOpId={measuredRelightOpId}
            onRelightMeasured={onRelightMeasured}
            activeTool={relightPreview && activeTool !== 'hand' && activeTool !== 'zoom' ? 'none' : activeTool}
            editingMask={editingMask}
            brush={brush}
            selectionMode={selectionMode}
            selectionFeather={selectionFeather}
            wandTolerance={wandTolerance}
            wandContiguous={wandContiguous}
            cropAspect={cropAspect}
            pendingCrop={pendingCrop}
            onChangePendingCrop={setPendingCrop}
            onUpdateDoc={updateActiveDoc}
            maintainAspectRatio={maintainAspectRatio}
            onCreateTextAt={(pt) => {
              const content = window.prompt('Enter text:', 'New Text');
              if (content === null || !content.trim()) return;
              updateActiveDoc(
                (d) => createTextLayerInDoc(d, { content: content.trim(), x: pt.x, y: pt.y, color: foregroundColor }).doc,
                'Add Text Layer'
              );
              setActiveTool('move');
            }}
            onEditTextLayer={(layer) => {
              if (!layer.text) return;
              const next = window.prompt('Edit text:', layer.text.content);
              if (next === null) return;
              updateActiveDoc((d) => updateTextLayerInDoc(d, layer.id, { content: next }), 'Edit Text');
            }}
            onSetZoomPan={(zoom, panX, panY) =>
              updateActiveDoc((d) => ({ ...d, zoom, panX, panY }))
            }
            onPickColor={pickColor}
            onDropFiles={handleOpenImageFiles}
            showSelectionMaskOverlay={Boolean(relightPreview) || srShowMaskOverlay}
            smartRemoveStatus={
              srSegmenting || srProcessing
                ? {
                    busy: true,
                    stageLabel: srSegmenting
                      ? 'Detecting object with SAM...'
                      : srProgressStage || 'Removing object with LaMa...',
                    onCancel: () => {
                      srSegAbortRef.current?.abort();
                      srAbortRef.current?.abort();
                      setSrSegmenting(false);
                      setSrProcessing(false);
                      setSrStage('cancelled');
                    },
                  }
                : undefined
            }
            onSmartRemoveSegmentStart={() => {
              srSegAbortRef.current?.abort();
              const ctrl = new AbortController();
              srSegAbortRef.current = ctrl;
              setSrSegmenting(true);
              setSrStage('detecting_object');
              setSrError(null);
              return ctrl.signal;
            }}
            onSmartRemoveSegmentError={(errMsg) => {
              setSrSegmenting(false);
              setSrStage('failed');
              setSrError(errMsg);
            }}
            onSmartRemoveSegmented={(conf, method, rawMask) => {
              setSrSegmenting(false);
              setSrStage('selection_ready');
              setSrConfidence(conf);
              setSrMethod(method);
              setSrOriginalAiMask(rawMask ? new Uint8Array(rawMask) : null);
              setSrError(null);
            }}
          />
        ) : (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#71717a' }}>
            Create or open an image to start editing.
          </div>
        )}

        {/* Right Sidebar */}
        <aside
          className="lumina-sidebar"
          style={{
            backgroundColor: '#202024',
            borderLeft: '1px solid #303036',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              borderBottom: '1px solid #303036',
              backgroundColor: '#1b1b1f',
            }}
          >
            {(['layers', 'adjustments', 'ai', 'history', 'color'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setRightTab(tab)}
                style={{
                  flex: 1,
                  padding: '8px 4px',
                  background: rightTab === tab ? '#202024' : 'transparent',
                  border: 'none',
                  borderBottom: rightTab === tab ? '2px solid #3b82f6' : '2px solid transparent',
                  color: rightTab === tab ? '#f4f4f5' : '#71717a',
                  fontSize: 11,
                  fontWeight: 600,
                  textTransform: tab === 'ai' ? 'uppercase' : 'capitalize',
                  cursor: 'pointer',
                }}
              >
                {tab === 'ai' ? 'AI' : tab}
              </button>
            ))}
          </div>

          <div style={{ flex: 1, overflow: 'hidden' }}>
            {activeDoc && rightTab === 'layers' && (
              <LayersPanel
                doc={activeDoc}
                editingMask={editingMask}
                onSetEditingMask={setEditingMask}
                onSelectLayer={(id) =>
                  updateActiveDoc((d) => ({ ...d, activeLayerId: id }))
                }
                onToggleVisibility={(id) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) => (l.id === id ? { ...l, visible: !l.visible } : l)),
                    }),
                    'Toggle Layer Visibility'
                  )
                }
                onToggleLock={(id) =>
                  updateActiveDoc((d) => ({
                    ...d,
                    layers: d.layers.map((l) => (l.id === id ? { ...l, locked: !l.locked } : l)),
                  }))
                }
                onRenameLayer={(id, name) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) => (l.id === id ? { ...l, name } : l)),
                    }),
                    'Rename Layer'
                  )
                }
                onChangeOpacity={(opacity) =>
                  updateActiveDoc((d) => ({
                    ...d,
                    layers: d.layers.map((l) => (l.id === d.activeLayerId ? { ...l, opacity } : l)),
                  }))
                }
                onChangeBlendMode={(blendMode: BlendMode) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) => (l.id === d.activeLayerId ? { ...l, blendMode } : l)),
                    }),
                    `Blend Mode: ${blendMode}`
                  )
                }
                onAddRasterLayer={() => {
                  const c = document.createElement('canvas');
                  c.width = activeDoc.width;
                  c.height = activeDoc.height;
                  const newLayer: Layer = {
                    id: crypto.randomUUID(),
                    name: `Layer ${activeDoc.layers.length + 1}`,
                    type: 'raster',
                    visible: true,
                    locked: false,
                    opacity: 100,
                    fill: 100,
                    blendMode: 'normal',
                    x: 0,
                    y: 0,
                    width: activeDoc.width,
                    height: activeDoc.height,
                    canvas: c,
                    adjustments: { ...DEFAULT_ADJUSTMENTS },
                    parentId: null,
                  };
                  newLayer.thumbnailUrl = generateLayerThumbnail(newLayer);
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: [newLayer, ...d.layers],
                      activeLayerId: newLayer.id,
                    }),
                    'New Raster Layer'
                  );
                }}
                onAddAdjustmentLayer={() => {
                  const adjLayer: Layer = {
                    id: crypto.randomUUID(),
                    name: `Adjustments ${activeDoc.layers.length + 1}`,
                    type: 'adjustment',
                    visible: true,
                    locked: false,
                    opacity: 100,
                    fill: 100,
                    blendMode: 'normal',
                    x: 0,
                    y: 0,
                    width: activeDoc.width,
                    height: activeDoc.height,
                    adjustments: { ...DEFAULT_ADJUSTMENTS },
                    parentId: null,
                  };
                  adjLayer.thumbnailUrl = generateLayerThumbnail(adjLayer);
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: [adjLayer, ...d.layers],
                      activeLayerId: adjLayer.id,
                    }),
                    'New Adjustment Layer'
                  );
                  setRightTab('adjustments');
                }}
                onAddGroup={() => {
                  const grp: Layer = {
                    id: crypto.randomUUID(),
                    name: `Group ${activeDoc.layers.length + 1}`,
                    type: 'group',
                    visible: true,
                    locked: false,
                    opacity: 100,
                    fill: 100,
                    blendMode: 'normal',
                    x: 0,
                    y: 0,
                    width: activeDoc.width,
                    height: activeDoc.height,
                    adjustments: { ...DEFAULT_ADJUSTMENTS },
                    parentId: null,
                    expanded: true,
                  };
                  grp.thumbnailUrl = generateLayerThumbnail(grp);
                  updateActiveDoc(
                    (d) => ({ ...d, layers: [grp, ...d.layers], activeLayerId: grp.id }),
                    'New Layer Group'
                  );
                }}
                onDuplicateLayer={() => {
                  if (!activeLayer) return;
                  const dup: Layer = {
                    ...activeLayer,
                    id: crypto.randomUUID(),
                    name: `${activeLayer.name} Copy`,
                    adjustments: { ...activeLayer.adjustments },
                    canvas: activeLayer.canvas ? cloneCanvas(activeLayer.canvas) : undefined,
                    mask: activeLayer.mask
                      ? { ...activeLayer.mask, canvas: cloneCanvas(activeLayer.mask.canvas) }
                      : undefined,
                  };
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: [dup, ...d.layers],
                      activeLayerId: dup.id,
                    }),
                    'Duplicate Layer'
                  );
                }}
                onDeleteLayer={() => {
                  if (activeDoc.layers.length <= 1) return;
                  updateActiveDoc((d) => {
                    const remaining = d.layers.filter((l) => l.id !== d.activeLayerId);
                    return {
                      ...d,
                      layers: remaining,
                      activeLayerId: remaining[0]?.id ?? '',
                    };
                  }, 'Delete Layer');
                }}
                onMoveLayer={(dir) => {
                  const idx = activeDoc.layers.findIndex((l) => l.id === activeDoc.activeLayerId);
                  if (idx === -1) return;
                  const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
                  if (targetIdx < 0 || targetIdx >= activeDoc.layers.length) return;
                  updateActiveDoc((d) => {
                    const arr = [...d.layers];
                    const [item] = arr.splice(idx, 1);
                    arr.splice(targetIdx, 0, item);
                    return { ...d, layers: arr };
                  }, `Reorder Layer ${dir}`);
                }}
                onMergeDown={() => {
                  const idx = activeDoc.layers.findIndex((l) => l.id === activeDoc.activeLayerId);
                  if (idx < 0 || idx >= activeDoc.layers.length - 1) return;
                  const top = activeDoc.layers[idx];
                  const bottom = activeDoc.layers[idx + 1];
                  if (top.type !== 'raster' || bottom.type !== 'raster' || !top.canvas || !bottom.canvas) return;
                  const merged = cloneCanvas(bottom.canvas);
                  const mctx = merged.getContext('2d')!;
                  mctx.globalAlpha = top.opacity / 100;
                  mctx.drawImage(top.canvas, top.x - bottom.x, top.y - bottom.y);
                  const mergedLayer: Layer = {
                    ...bottom,
                    canvas: merged,
                  };
                  mergedLayer.thumbnailUrl = generateLayerThumbnail(mergedLayer);
                  updateActiveDoc((d) => {
                    const next = d.layers.filter((l) => l.id !== top.id).map((l) => (l.id === bottom.id ? mergedLayer : l));
                    return { ...d, layers: next, activeLayerId: mergedLayer.id };
                  }, 'Merge Down');
                }}
                onFlatten={() => {
                  const flat = document.createElement('canvas');
                  flat.width = activeDoc.width;
                  flat.height = activeDoc.height;
                  compositeDocument(activeDoc, flat.getContext('2d')!);
                  const flatLayer: Layer = {
                    id: crypto.randomUUID(),
                    name: 'Flattened Image',
                    type: 'raster',
                    visible: true,
                    locked: false,
                    opacity: 100,
                    fill: 100,
                    blendMode: 'normal',
                    x: 0,
                    y: 0,
                    width: activeDoc.width,
                    height: activeDoc.height,
                    canvas: flat,
                    adjustments: { ...DEFAULT_ADJUSTMENTS },
                    parentId: null,
                  };
                  flatLayer.thumbnailUrl = generateLayerThumbnail(flatLayer);
                  updateActiveDoc(
                    (d) => ({ ...d, layers: [flatLayer], activeLayerId: flatLayer.id }),
                    'Flatten Image'
                  );
                }}
                onAddMask={(mode) => {
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) =>
                        l.id === d.activeLayerId
                          ? { ...l, mask: createLayerMask(d.width, d.height, mode, d.selection) }
                          : l
                      ),
                    }),
                    mode === 'selection' ? 'Create Mask from Selection' : 'Add Layer Mask'
                  );
                  setEditingMask(true);
                }}
                onToggleMaskEnabled={() =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) =>
                        l.id === d.activeLayerId && l.mask
                          ? { ...l, mask: { ...l.mask, enabled: !l.mask.enabled } }
                          : l
                      ),
                    }),
                    'Toggle Mask'
                  )
                }
                onInvertMask={() =>
                  updateActiveDoc((d) => {
                    const nextLayers = d.layers.map((l) => {
                      if (l.id === d.activeLayerId && l.mask) {
                        const cloned = { ...l.mask, canvas: cloneCanvas(l.mask.canvas) };
                        invertMaskCanvas(cloned);
                        return { ...l, mask: cloned };
                      }
                      return l;
                    });
                    return { ...d, layers: nextLayers };
                  }, 'Invert Layer Mask')
                }
                onToggleMaskOverlay={() =>
                  updateActiveDoc((d) => ({
                    ...d,
                    layers: d.layers.map((l) =>
                      l.id === d.activeLayerId && l.mask
                        ? { ...l, mask: { ...l.mask, showOverlay: !l.mask.showOverlay } }
                        : l
                    ),
                  }))
                }
                onChangeMaskDensity={(density) =>
                  updateActiveDoc((d) => ({
                    ...d,
                    layers: d.layers.map((l) =>
                      l.id === d.activeLayerId && l.mask
                        ? { ...l, mask: { ...l.mask, density } }
                        : l
                    ),
                  }))
                }
                onDeleteMask={() => {
                  setEditingMask(false);
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) =>
                        l.id === d.activeLayerId ? { ...l, mask: undefined } : l
                      ),
                    }),
                    'Delete Layer Mask'
                  );
                }}
              />
            )}

            {activeDoc && rightTab === 'adjustments' && (
              <AdjustmentsPanel
                layer={activeLayer}
                onChangeAdjustments={(patch: Partial<BasicAdjustments>, commitHistory?: boolean) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) =>
                        l.id === d.activeLayerId
                          ? { ...l, adjustments: { ...l.adjustments, ...patch } }
                          : l
                      ),
                    }),
                    commitHistory ? 'Adjust Layer Tone/Color' : undefined
                  )
                }
                onResetAdjustments={() =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      layers: d.layers.map((l) =>
                        l.id === d.activeLayerId
                          ? { ...l, adjustments: { ...DEFAULT_ADJUSTMENTS } }
                          : l
                      ),
                    }),
                    'Reset Adjustments'
                  )
                }
              />
            )}

            {activeDoc && rightTab === 'ai' && (
              <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
                <div style={{ display: 'flex', borderBottom: '1px solid #303036', backgroundColor: '#18181b', flexShrink: 0 }}>
                  <button
                    onClick={() => setAiSubTab('conversational')}
                    style={{
                      flex: 1,
                      padding: '6px 4px',
                      fontSize: 10,
                      fontWeight: 600,
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: aiSubTab === 'conversational' ? '#27272a' : 'transparent',
                      color: aiSubTab === 'conversational' ? '#93c5fd' : '#71717a',
                      borderBottom: aiSubTab === 'conversational' ? '2px solid #3b82f6' : '2px solid transparent',
                    }}
                  >
                    Conversational
                  </button>
                  <button
                    onClick={() => setAiSubTab('smart-remove')}
                    style={{
                      flex: 1,
                      padding: '6px 4px',
                      fontSize: 10,
                      fontWeight: 600,
                      border: 'none',
                      cursor: 'pointer',
                      backgroundColor: aiSubTab === 'smart-remove' ? '#27272a' : 'transparent',
                      color: aiSubTab === 'smart-remove' ? '#93c5fd' : '#71717a',
                      borderBottom: aiSubTab === 'smart-remove' ? '2px solid #3b82f6' : '2px solid transparent',
                    }}
                  >
                    Smart Remove
                  </button>
                </div>

                <div style={{ flex: 1, overflow: 'hidden' }}>
                  {aiSubTab === 'conversational' ? (
                    <ConversationalPanel
                      doc={activeDoc}
                      slmStatus={slmStatus}
                      providerStatus={providerStatus}
                      onChangeProviderMode={async (mode) => {
                        const updated = await setAiProviderMode(mode);
                        if (updated) setProviderStatus(updated);
                      }}
                      visualContext={visualContext}
                      stage={convStage}
                      clarificationMsg={convClarification}
                      answerMsg={convAnswer}
                      errorMsg={convError}
                      pendingOpId={convPendingOpId}
                      onSubmitCommand={async (cmd) => {
                        setRelightDraft(null);
                        setGuided(null);
                        if (!activeLayer?.canvas) {
                          setConvError('Select a raster image layer first.');
                          return;
                        }
                        const targetDocId = activeDoc.id;
                        const targetLayerId = activeLayer.id;
                        setConvError(null);
                        setConvClarification(null);
                        setConvAnswer(null);
                        setConvStage('Understanding command');

                        // Remove any unaccepted pending preview before starting a new command
                        if (convPendingOpId) {
                          updateActiveDoc((d) => ({
                            ...d,
                            aiOperations: (d.aiOperations ?? []).filter((o) => o.id !== convPendingOpId),
                          }));
                          setConvPendingOpId(null);
                        }

                        const workingCanvas = getWorkingLayerCanvas(activeDoc, activeLayer);
                        const stateSig = getLayerStateSignature(activeDoc, targetLayerId);
                        const visualCtx = await getOrAnalyzeVisualContext(targetDocId, stateSig, workingCanvas);
                        setVisualContext(visualCtx);

                        // Handle non-editing visual questions directly without modifying the image
                        if (isVisualQuestion(cmd)) {
                          setConvAnswer(answerVisualQuestion(cmd, visualCtx));
                          setConvStage('idle');
                          return;
                        }

                        // 0. Check Unified Editor Action Registry (layers, text, transform, align, crop, resize, rotate)
                        const editorPlan = planAiEditorActions(cmd, activeDoc);
                        let docForAdjustments = activeDoc;
                        if (editorPlan.commands.length > 0) {
                          const execRes = executeAiEditorCommands(activeDoc, editorPlan.commands);
                          if (execRes.errors.length > 0 && execRes.executedDescriptions.length === 0) {
                            setConvError(execRes.errors.join(' '));
                            setConvStage('Failed');
                            return;
                          }
                          docForAdjustments = execRes.doc;
                          updateActiveDoc(() => execRes.doc, editorPlan.summary || 'AI Editor Action');
                          if (editorPlan.remainingAdjustmentClauses.length === 0) {
                            setConvAnswer(`Executed: ${execRes.executedDescriptions.join('; ')}`);
                            setConvStage('Applied');
                            return;
                          }
                        }

                        const adjCommand =
                          editorPlan.commands.length > 0 && editorPlan.remainingAdjustmentClauses.length > 0
                            ? editorPlan.remainingAdjustmentClauses.join(', ')
                            : cmd;
                        const prevConvOps = (docForAdjustments.aiOperations ?? []).filter(
                          (o) => o.conversational && !o.conversational.isPreview
                        );
                        let parserSource: 'slm' | 'rule-based-fallback' = 'rule-based-fallback';
                        let slmModelId: string | undefined;
                        let plan = planConversationalOperations(adjCommand, {
                          hasActiveSelection: Boolean(docForAdjustments.selection?.active),
                          previousConversationalOps: prevConvOps,
                          visualContext: visualCtx,
                        });

                        if (plan.guidedTargets) {
                          srSegAbortRef.current?.abort();
                          setGuided({ names: plan.guidedTargets, first: null });
                          setAiSubTab('smart-remove');
                          setActiveTool('smart-remove');
                          setSelectionMode('replace');
                          setSrShowMaskOverlay(true);
                          setSrOriginalAiMask(null);
                          setSrConfidence(null);
                          setSrError(null);
                          setSrStage('idle');
                          updateActiveDoc(d => ({ ...d, selection: null }));
                          setConvStage('idle');
                          return;
                        }
                        // Keep removal commands grounded in the editor's active selection.
                        const usesSelectionForRemoval = plan.operations.some(
                          (op) => op.isRemoval && op.region.type === 'global' && op.region.target === 'current_selection'
                        );
                        if (
                          slmStatus?.enabled &&
                          !usesSelectionForRemoval &&
                          plan.action !== 'undo' &&
                          plan.action !== 'redo' &&
                          plan.action !== 'refine_plan'
                        ) {
                          const slmRes = await tryParseWithSlm(adjCommand, undefined, visualCtx);
                          if (slmRes && slmRes.plan.operations.length > 0) {
                            plan = slmRes.plan;
                            parserSource = 'slm';
                            slmModelId = slmRes.modelId;
                          }
                        }

                        if (plan.action === 'undo') {
                          handleUndo();
                          setConvStage('idle');
                          return;
                        }
                        if (plan.action === 'redo') {
                          handleRedo();
                          setConvStage('idle');
                          return;
                        }
                        if (plan.action === 'clarify') {
                          setConvClarification(plan.clarificationQuestion ?? 'Please clarify your editing instruction.');
                          setConvStage('idle');
                          return;
                        }
                        if (plan.action === 'plan' && plan.operations.length === 0) {
                          setConvError('Could not generate any valid adjustments for that instruction. Try specifying a change (e.g. brighten, warm up, increase contrast) or target region.');
                          setConvStage('Failed');
                          return;
                        }

                        // Targeted refinement of an existing single or grouped Edit Card
                        if (plan.action === 'refine_plan' && plan.refinement) {
                          const ref = plan.refinement;
                          const targetOp = prevConvOps.find((o) => o.id === ref.targetOpId);
                          if (!targetOp?.conversational) {
                            setConvClarification('No previous conversational edit found to refine.');
                            setConvStage('idle');
                            return;
                          }

                          let exclMask: Uint8Array | null = null;
                          if (ref.kind === 'exclude_region' && ref.excludeRegion) {
                            setConvStage('Resolving target region');
                            const res = await resolveRegionToMask(
                              ref.excludeRegion,
                              workingCanvas,
                              stateSig,
                              activeDoc.selection
                            );
                            exclMask = res.mask;
                          }

                          updateActiveDoc((d) => ({
                            ...d,
                            aiOperations: (d.aiOperations ?? []).map((o) => {
                              if (o.id !== targetOp.id || !o.conversational) return o;
                              const conv = o.conversational;

                              if (ref.kind === 'scale_all' && ref.multiplier) {
                                return {
                                  ...o,
                                  conversational: {
                                    ...conv,
                                    intensityScale: Math.max(0.1, Math.min(2.0, Number((conv.intensityScale * ref.multiplier).toFixed(2)))),
                                    interpretedSummary: `${conv.interpretedSummary} (${ref.summary})`,
                                  },
                                };
                              }

                              const applyParamEdit = (
                                adj: Partial<BasicAdjustments>,
                                effects?: typeof conv.effects,
                                lighting?: typeof conv.lighting,
                                subOperationId?: string
                              ) => {
                                if (ref.targetSubOperationId && subOperationId !== ref.targetSubOperationId) {
                                  return { nextAdj: adj, nextEffects: effects, nextLighting: lighting };
                                }
                                const nextAdj = { ...adj };
                                const nextEffects = effects ? { ...effects } : undefined;
                                let nextLighting = lighting ? { ...lighting } : undefined;
                                if (ref.kind === 'remove_param' && ref.paramKey) {
                                  if (ref.paramKey === 'vignette' && nextEffects) delete nextEffects.vignette;
                                  else if (ref.paramKey === 'blur' && nextEffects) delete nextEffects.blur;
                                  else if (ref.paramKey === 'sharpen' && nextEffects) delete nextEffects.sharpen;
                                  else if (ref.paramKey === 'lighting') nextLighting = undefined;
                                  else delete nextAdj[ref.paramKey as keyof BasicAdjustments];
                                } else if (ref.kind === 'scale_param' && ref.paramKey && ref.multiplier) {
                                  const k = ref.paramKey as keyof BasicAdjustments;
                                  if (typeof nextAdj[k] === 'number') {
                                    nextAdj[k] = Number(((nextAdj[k] as number) * ref.multiplier).toFixed(2));
                                  }
                                } else if (ref.kind === 'update_sub_region_param' && ref.paramKey && ref.delta) {
                                  const k = ref.paramKey as keyof BasicAdjustments;
                                  const value = Number(((nextAdj[k] ?? 0) + ref.delta).toFixed(2));
                                  nextAdj[k] = k === 'temperature' ? Math.max(-100, Math.min(100, value)) : value;
                                }
                                return { nextAdj, nextEffects, nextLighting };
                              };

                              const nextSubs = conv.subOperations?.map((sub) => {
                                if (ref.kind === 'exclude_region' && exclMask) {
                                  const isTargetExcl = sub.regionLabel.toLowerCase() === (ref.excludeRegion?.type === 'semantic' ? ref.excludeRegion.target : '');
                                  if (isTargetExcl) return { ...sub, enabled: false };
                                  const updatedMask = combineRegionMasks('exclude', sub.maskData, exclMask);
                                  return {
                                    ...sub,
                                    maskData: updatedMask,
                                    maskPreviewUrl: createMaskPreviewDataUrl(updatedMask, activeDoc.width, activeDoc.height),
                                  };
                                }
                                if (
                                  ref.kind === 'update_sub_region_param' &&
                                  ref.targetRegionLabel &&
                                  !sub.regionLabel.toLowerCase().includes(ref.targetRegionLabel)
                                ) {
                                  return sub;
                                }
                                const { nextAdj, nextEffects, nextLighting } = applyParamEdit(
                                  sub.adjustments,
                                  sub.effects,
                                  sub.lighting,
                                  sub.id
                                );
                                return { ...sub, adjustments: nextAdj, effects: nextEffects, lighting: nextLighting };
                              });

                              const { nextAdj, nextEffects, nextLighting } = applyParamEdit(
                                conv.adjustments,
                                conv.effects,
                                conv.lighting,
                                conv.subOperations?.[0]?.id
                              );
                              const nextOpMask =
                                ref.kind === 'exclude_region' && exclMask
                                  ? combineRegionMasks('exclude', o.maskData, exclMask)
                                  : o.maskData;

                              return {
                                ...o,
                                maskData: nextOpMask,
                                maskPreviewUrl: createMaskPreviewDataUrl(nextOpMask, activeDoc.width, activeDoc.height),
                                conversational: {
                                  ...conv,
                                  adjustments: nextAdj,
                                  effects: nextEffects,
                                  lighting: nextLighting,
                                  subOperations: nextSubs,
                                  interpretedSummary: `${conv.interpretedSummary} (${ref.summary})`,
                                },
                              };
                            }),
                          }), 'Refine Conversational Plan');
                          setConvStage('Applied');
                          return;
                        }

                        // Preview-first workflow for single or multi-operation plan (including Smart Remove)
                        const ctrl = new AbortController();
                        convAbortRef.current = ctrl;
                        try {
                          setConvStage('Resolving target region');
                          const removalItems = plan.operations.filter((op) => op.isRemoval);
                          const adjustItems = plan.operations.filter((op) => !op.isRemoval);

                          let currentWorkingCanvas = workingCanvas;
                          let currentStateSig = stateSig;
                          let committedRemovalOp: AiEditOperation | null = null;

                          if (removalItems.length > 0) {
                            const rem = removalItems[0];
                            const resolvedRem = await resolveRegionToMask(
                              rem.region,
                              currentWorkingCanvas,
                              currentStateSig,
                              activeDoc.selection,
                              ctrl.signal
                            );
                            if (ctrl.signal.aborted) return;

                            const remSel = combineSelections(
                              null,
                              resolvedRem.mask,
                              activeDoc.width,
                              activeDoc.height,
                              'replace'
                            );
                            if (!remSel) {
                              setConvError('Could not isolate target region to remove.');
                              setConvStage('Failed');
                              return;
                            }

                            // Pure conversational removal: hand off to Smart Remove human-in-the-loop boundary refinement!
                            if (adjustItems.length === 0) {
                              setSrOriginalAiMask(new Uint8Array(resolvedRem.mask));
                              setSrMethod(resolvedRem.method);
                              setSrStage('selection_ready');
                              setAiSubTab('smart-remove');
                              setActiveTool('smart-remove');
                              updateActiveDoc(
                                (d) => ({ ...d, selection: remSel }),
                                'Conversational Object Selection'
                              );
                              setConvStage('idle');
                              return;
                            }

                            // Combined workflow: execute Smart Remove first, then preview adjustments on updated state
                            setConvStage('Preparing adjustment');
                            committedRemovalOp = await runSmartRemovePipeline({
                              layerCanvas: currentWorkingCanvas,
                              layerId: targetLayerId,
                              selection: remSel,
                              mode: inpaintMode,
                              ...srMaskParameters,
                              variantCount: srVariantCount,
                              segmentationMethod: resolvedRem.method,
                              signal: ctrl.signal,
                            });
                            if (ctrl.signal.aborted) return;

                            const updatedDoc: DocumentTab = {
                              ...activeDoc,
                              aiOperations: [...(activeDoc.aiOperations ?? []), committedRemovalOp],
                            };
                            currentWorkingCanvas = getWorkingLayerCanvas(updatedDoc, activeLayer);
                            currentStateSig = getLayerStateSignature(updatedDoc, targetLayerId);
                          }

                          const subOps: ConversationalSubOperation[] = [];
                          let anyAiMask = false;
                          let firstModelUsed: string | undefined;

                          for (const item of adjustItems) {
                            const resolved = await resolveRegionToMask(
                              item.region,
                              currentWorkingCanvas,
                              currentStateSig,
                              activeDoc.selection,
                              ctrl.signal
                            );
                            if (ctrl.signal.aborted) return;

                            const validation = validateMaskForInpaint(resolved.mask, activeDoc.width, activeDoc.height);
                            if (!validation.valid) continue;

                            if (resolved.usedAiModel) anyAiMask = true;
                            if (resolved.modelUsed && !firstModelUsed) firstModelUsed = resolved.modelUsed;

                            subOps.push({
                              id: crypto.randomUUID(),
                              operationType: item.operationType,
                              label: item.label,
                              regionLabel: item.regionLabel,
                              regionSpec: item.region,
                              maskData: resolved.mask,
                              maskPreviewUrl: createMaskPreviewDataUrl(resolved.mask, activeDoc.width, activeDoc.height),
                              maskAreaPercent: validation.areaPercent,
                              segmentationMethod: resolved.method,
                              executionType: resolved.usedAiModel ? 'ai-assisted' : 'parametric',
                              adjustments: item.parameters,
                              lighting: item.lighting,
                              effects: item.effects,
                              enabled: true,
                              intensityScale: 1.0,
                              modelUsed: resolved.modelUsed,
                            });
                          }

                          if (ctrl.signal.aborted || activeTabId !== targetDocId) return;

                          if (subOps.length === 0) {
                            setConvError('Resolved region masks were empty.');
                            setConvStage('Failed');
                            return;
                          }

                          setConvStage('Rendering preview');
                          const opId = crypto.randomUUID();
                          const primarySub = subOps[0];
                          const executionType = anyAiMask ? 'ai-assisted' : 'parametric';
                          const newOp: AiEditOperation = {
                            id: opId,
                            kind: 'relight',
                            operationName:
                              subOps.length > 1
                                ? `AI Plan (${subOps.length} edits)`
                                : plan.operations[0].presetName
                                  ? `Preset: ${plan.operations[0].presetName}`
                                  : `AI ${plan.operations[0].operationType.replace('_', ' ')}`,
                            prompt: cmd,
                            enabled: true,
                            targetLayerId,
                            region: { x: 0, y: 0, width: activeDoc.width, height: activeDoc.height },
                            maskData: primarySub.maskData,
                            maskPreviewUrl: primarySub.maskPreviewUrl,
                            maskAreaPercent: primarySub.maskAreaPercent,
                            segmentationMethod: primarySub.segmentationMethod,
                            inpaintingModel: firstModelUsed || 'Parametric Engine',
                            processingMode: 'balanced',
                            parameters: { dilation: 0, feather: 0, includeShadow: false },
                            seed: 0,
                            processingTimeMs: 0,
                            resolutionProcessed: `${activeDoc.width}×${activeDoc.height}px`,
                            isGenerative: false,
                            aiFootprintEstimate: anyAiMask
                              ? 'SAM Mask + Parametric (0 generative pixels)'
                              : 'Parametric CPU (0 generative pixels)',
                            status: 'completed',
                            variants: [],
                            activeVariantIndex: 0,
                            createdAt: Date.now(),
                            conversational: {
                              rawCommand: cmd,
                              interpretedSummary: plan.summary,
                              operationType: subOps.length > 1 ? 'grouped_plan' : primarySub.operationType,
                              regionLabel:
                                subOps.length > 1
                                  ? Array.from(new Set(subOps.map((s) => s.regionLabel))).join(', ')
                                  : primarySub.regionLabel,
                              regionSpec: primarySub.regionSpec,
                              executionType,
                              adjustments: primarySub.adjustments,
                              lighting: primarySub.lighting,
                              effects: primarySub.effects,
                              presetName: plan.operations[0].presetName,
                              intensityScale: 1.0,
                              pixelGeneration: 'None',
                              modelUsed: firstModelUsed,
                              parserSource,
                              slmModelId,
                              isPreview: true,
                              subOperations: subOps,
                            },
                          };

                          const isLocalized = subOps.length === 1 && primarySub.regionSpec.type !== 'global';
                          const previewSel = isLocalized
                            ? combineSelections(null, primarySub.maskData, activeDoc.width, activeDoc.height, 'replace')
                            : activeDoc.selection;

                          updateActiveDoc((d) => ({
                            ...d,
                            aiOperations: [
                              ...(d.aiOperations ?? []),
                              ...(committedRemovalOp ? [committedRemovalOp] : []),
                              newOp,
                            ],
                            selection: previewSel,
                          }));
                          setConvPendingOpId(opId);
                          setConvStage('Ready to apply');
                        } catch (err) {
                          if (err instanceof DOMException && err.name === 'AbortError') {
                            setConvStage('idle');
                          } else {
                            setConvError(err instanceof Error ? err.message : 'Failed to process command');
                            setConvStage('Failed');
                          }
                        } finally {
                          convAbortRef.current = null;
                        }
                      }}
                      onCancelPending={() => {
                        convAbortRef.current?.abort();
                        setConvStage('idle');
                      }}
                      onAcceptPending={() => {
                        if (!convPendingOpId) return;
                        const acceptedId = convPendingOpId;
                        const acceptedOp = activeDoc.aiOperations?.find((o) => o.id === acceptedId);
                        const processingTimeMs = acceptedOp && acceptRelightMeasurement(acceptedOp, 'apply');
                        setConvPendingOpId(null);
                        setConvStage('Applied');
                        updateActiveDoc(
                          (d) => ({
                            ...d,
                            selection: null,
                            aiOperations: (d.aiOperations ?? []).map((o) =>
                              o.id === acceptedId && o.conversational
                                ? {
                                    ...o,
                                    processingTimeMs: processingTimeMs ?? o.processingTimeMs,
                                    conversational: { ...o.conversational, isPreview: false },
                                  }
                                : o
                            ),
                          }),
                          acceptedOp?.operationName || 'Conversational AI Edit'
                        );
                      }}
                      onRejectPending={() => {
                        if (!convPendingOpId) return;
                        const idToRemove = convPendingOpId;
                        setConvPendingOpId(null);
                        setConvStage('idle');
                        updateActiveDoc((d) => ({
                          ...d,
                          aiOperations: (d.aiOperations ?? []).filter((o) => o.id !== idToRemove),
                          selection: null,
                        }));
                      }}
                      onUpdatePendingIntensity={(scale) => {
                        if (!convPendingOpId) return;
                        updateActiveDoc((d) => ({
                          ...d,
                          aiOperations: (d.aiOperations ?? []).map((o) =>
                            o.id === convPendingOpId && o.conversational
                              ? { ...o, conversational: { ...o.conversational, intensityScale: scale } }
                              : o
                          ),
                        }));
                      }}
                      onMorphPendingMask={(delta) => {
                        if (!convPendingOpId) return;
                        const op = activeDoc.aiOperations?.find((o) => o.id === convPendingOpId);
                        if (!op) return;
                        const morphed = morphMask(op.maskData, activeDoc.width, activeDoc.height, delta);
                        const nextSel = combineSelections(null, morphed, activeDoc.width, activeDoc.height, 'replace');
                        updateActiveDoc((d) => ({
                          ...d,
                          selection: nextSel,
                          aiOperations: (d.aiOperations ?? []).map((o) =>
                            o.id === convPendingOpId
                              ? replaceRelightMask(o, undefined, {
                                  maskData: morphed,
                                  maskPreviewUrl: createMaskPreviewDataUrl(morphed, activeDoc.width, activeDoc.height),
                                  maskAreaPercent: validateMaskForInpaint(morphed, activeDoc.width, activeDoc.height).areaPercent,
                                  segmentationMethod: 'Refined Region Mask',
                                })
                              : o
                          ),
                        }));
                      }}
                      onToggleOperation={(opId) =>
                        updateActiveDoc(
                          (d) => ({
                            ...d,
                            aiOperations: (d.aiOperations ?? []).map((op) =>
                              op.id === opId ? { ...op, enabled: !op.enabled } : op
                            ),
                          }),
                          'Toggle Conversational Edit'
                        )
                      }
                      onToggleSubOperation={(opId, subId) =>
                        updateActiveDoc(
                          (d) => ({
                            ...d,
                            aiOperations: (d.aiOperations ?? []).map((op) =>
                              op.id === opId && op.conversational?.subOperations
                                ? {
                                    ...op,
                                    conversational: {
                                      ...op.conversational,
                                      subOperations: op.conversational.subOperations.map((s) =>
                                        s.id === subId ? { ...s, enabled: !s.enabled } : s
                                      ),
                                    },
                                  }
                                : op
                            ),
                          }),
                          'Toggle Coordinated Sub-Operation'
                        )
                      }
                      onUpdateOpIntensity={(opId, scale) =>
                        updateActiveDoc((d) => ({
                          ...d,
                          aiOperations: (d.aiOperations ?? []).map((o) =>
                            o.id === opId && o.conversational
                              ? { ...o, conversational: { ...o.conversational, intensityScale: scale } }
                              : o
                          ),
                        }))
                      }
                      onUpdateOpParam={(opId, paramKey, value, subId) =>
                        updateActiveDoc((d) => ({
                          ...d,
                          aiOperations: (d.aiOperations ?? []).map((o) => {
                            if (o.id !== opId || !o.conversational) return o;
                            const isEffect = ['blur', 'sharpen', 'vignette', 'rain'].includes(paramKey);
                            const patchNode = <
                              T extends {
                                adjustments: typeof o.conversational.adjustments;
                                effects?: typeof o.conversational.effects;
                                lighting?: typeof o.conversational.lighting;
                              },
                            >(
                              node: T
                            ): T => {
                              if (paramKey === 'lightIntensity' && node.lighting) {
                                return { ...node, lighting: { ...node.lighting, intensity: value } };
                              }
                              if (isEffect) {
                                return { ...node, effects: { ...node.effects, [paramKey]: value } };
                              }
                              return { ...node, adjustments: { ...node.adjustments, [paramKey]: value } };
                            };

                            if (subId && o.conversational.subOperations) {
                              return {
                                ...o,
                                conversational: {
                                  ...o.conversational,
                                  subOperations: o.conversational.subOperations.map((s) =>
                                    s.id === subId ? patchNode(s) : s
                                  ),
                                },
                              };
                            }
                            return { ...o, conversational: patchNode(o.conversational) };
                          }),
                        }))
                      }
                      onLoadMaskFromOp={(opId, subId) => {
                        const op = activeDoc.aiOperations?.find((o) => o.id === opId);
                        if (!op) return;
                        const subs = op.conversational?.subOperations;
                        const sub = subId ? subs?.find((s) => s.id === subId) : subs?.[0];
                        const targetMask = sub ? sub.maskData : op.maskData;
                        if (op.kind === 'relight' && op.conversational && !op.conversational.isPreview && !convPendingOpId &&
                            targetMask.length === activeDoc.width * activeDoc.height) {
                          setRelightDraft({
                            docId: activeDoc.id, opId, subId: sub?.id, original: targetMask, mask: targetMask,
                          });
                          return;
                        }
                        const sel = combineSelections(null, targetMask, activeDoc.width, activeDoc.height, 'replace');
                        if (sel) {
                          updateActiveDoc((d) => ({ ...d, selection: sel }), 'Load Region Mask');
                        }
                      }}
                      maskRefinement={relightPreview && relightDraft ? {
                        opId: relightDraft.opId, subLabel: relightPreview.subLabel, canApply: relightPreview.canApply,
                      } : null}
                      onMorphRefinement={(delta) => setRelightDraft((draft) => draft && ({
                        ...draft, mask: morphMask(draft.mask, activeDoc.width, activeDoc.height, delta),
                      }))}
                      onCancelRefinement={() => setRelightDraft(null)}
                      onApplyRefinement={() => {
                        if (!relightPreview?.canApply) return;
                        const renderedOp = relightPreview.doc.aiOperations?.find((op) => op.id === relightPreview.source.id);
                        const processingTimeMs = renderedOp && acceptRelightMeasurement(renderedOp, 'refine-mask');
                        const result = processingTimeMs === undefined
                          ? relightPreview.result : { ...relightPreview.result, processingTimeMs };
                        setTabs((current) => current.map((doc) => {
                          if (doc.id !== activeDoc.id || !doc.aiOperations?.includes(relightPreview.source)) return doc;
                          return pushHistory(
                            replaceAiOperation(doc, relightPreview.source.id, result),
                            'Update Relight Mask'
                          );
                        }));
                        setRelightDraft(null);
                      }}
                      onDeleteOperation={(opId) =>
                        updateActiveDoc(
                          (d) => ({
                            ...d,
                            aiOperations: (d.aiOperations ?? []).filter((op) => op.id !== opId),
                          }),
                          'Delete Conversational Edit'
                        )
                      }
                      onToggleBeforeAfter={() =>
                        updateActiveDoc((d) => ({ ...d, beforeAfter: !d.beforeAfter }))
                      }
                    />
                  ) : (
                    <SmartRemovePanel
                guidedControls={guided && (
                  <div>
                    <p>Select and refine the mask for <strong>{guided.names[guided.first ? 1 : 0]}</strong>.</p>
                    <button disabled={!activeDoc.selection?.active || srSegmenting} onClick={() => {
                      const selected = activeDoc.selection;
                      if (!selected?.active) return;
                      if (!guided.first) {
                        setGuided({ ...guided, first: { ...selected, mask: selected.mask.slice() } });
                        updateActiveDoc(d => ({ ...d, selection: null }));
                        setSrOriginalAiMask(null);
                        setSrConfidence(null);
                        setActiveTool('smart-remove');
                        setSelectionMode('replace');
                      } else {
                        const selection = combineSelections(guided.first, selected.mask, activeDoc.width, activeDoc.height, 'add');
                        updateActiveDoc(d => ({ ...d, selection }), 'Review combined removal mask');
                        setSrOriginalAiMask(selection?.mask.slice() ?? null);
                        setSrMethod(`Guided selection: ${guided.names.join(' + ')}`);
                        setSrStage('selection_ready');
                        setGuided(null);
                      }
                    }}>{guided.first ? 'Review combined mask' : 'Confirm first mask'}</button>
                    <button onClick={() => {
                      srSegAbortRef.current?.abort();
                      setSrSegmenting(false);
                      setGuided(null);
                      setSrStage('idle');
                      setSrOriginalAiMask(null);
                      updateActiveDoc(d => ({ ...d, selection: null }));
                    }}>Cancel guided removal</button>
                  </div>
                )}
                doc={activeDoc}
                activeTool={activeTool}
                brush={brush}
                showMaskOverlay={srShowMaskOverlay}
                hasOriginalAiMask={Boolean(srOriginalAiMask)}
                smartRemoveStage={srStage}
                inpaintMode={srPanelMode}
                {...srPanelParameters}
                isRefiningEdit={Boolean(activeSrRefinement)}
                variantCount={srVariantCount}
                segmentationConfidence={srConfidence}
                segmentationMethod={srMethod}
                maskValidation={
                  activeDoc.selection?.active
                    ? validateMaskForInpaint(activeDoc.selection.mask, activeDoc.width, activeDoc.height)
                    : null
                }
                isProcessing={srProcessing}
                progressPct={srProgressPct}
                progressStage={srProgressStage}
                errorMsg={srError}
                onSelectTool={setActiveTool}
                onChangeBrush={(patch) => setBrush((b) => ({ ...b, ...patch }))}
                onToggleMaskOverlay={() => setSrShowMaskOverlay((v) => !v)}
                onFeatherSelection={(radius) => {
                  if (!activeDoc.selection?.active) return;
                  const copy = new Uint8Array(activeDoc.selection.mask);
                  featherMaskInPlace(copy, activeDoc.width, activeDoc.height, radius);
                  const nextSel = combineSelections(null, copy, activeDoc.width, activeDoc.height, 'replace', radius);
                  updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Feather Selection');
                }}
                onResetToAiMask={() => {
                  if (!srOriginalAiMask) return;
                  const nextSel = combineSelections(null, srOriginalAiMask, activeDoc.width, activeDoc.height, 'replace');
                  updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Reset Selection to AI Mask');
                }}
                onRetryLastAction={() => setSrError(null)}
                onChangeMode={(mode) => {
                  if (activeSrRefinement) setSrRefinement((current) => current && { ...current, mode });
                  else setInpaintMode(mode);
                }}
                onChangeDilation={(dilation) => updateSrPanelParameters({ dilation })}
                onChangeFeather={(feather) => updateSrPanelParameters({ feather })}
                onChangeIncludeShadow={(includeShadow) => updateSrPanelParameters({ includeShadow })}
                onChangeVariantCount={setSrVariantCount}
                onMorphSelection={(delta) => {
                  if (!activeDoc.selection?.active) return;
                  const morphed = morphMask(
                    activeDoc.selection.mask,
                    activeDoc.width,
                    activeDoc.height,
                    delta
                  );
                  const nextSel = combineSelections(
                    null,
                    morphed,
                    activeDoc.width,
                    activeDoc.height,
                    'replace'
                  );
                  updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Refine Selection Mask');
                }}
                onCleanupSelection={() => {
                  if (!activeDoc.selection?.active) return;
                  const cleaned = cleanupMask(
                    activeDoc.selection.mask,
                    activeDoc.width,
                    activeDoc.height
                  );
                  const nextSel = combineSelections(
                    null,
                    cleaned,
                    activeDoc.width,
                    activeDoc.height,
                    'replace'
                  );
                  updateActiveDoc((d) => ({ ...d, selection: nextSel }), 'Cleanup Selection Mask');
                }}
                onInvertSelection={() => {
                  if (!activeDoc.selection?.active) return;
                  updateActiveDoc(
                    (d) => ({ ...d, selection: d.selection ? invertSelection(d.selection) : null }),
                    'Invert Selection'
                  );
                }}
                onClearSelection={() => {
                  if (!activeDoc.selection?.active && !activeSrRefinement) return;
                  setSrConfidence(null);
                  setSrOriginalAiMask(null);
                  setSrRefinement(null);
                  setSrStage('idle');
                  updateActiveDoc((d) => ({ ...d, selection: null }), 'Deselect');
                }}
                onRunRemove={async () => {
                  if (!activeDoc.selection?.active || !activeLayer?.canvas) return;
                  const selection = activeDoc.selection;
                  const operations = activeDoc.aiOperations ?? [];
                  const editIndex = activeSrRefinement
                    ? operations.findIndex((op) => op.id === activeSrRefinement.operationId)
                    : -1;
                  const edit = operations[editIndex];
                  if (activeSrRefinement && edit?.targetLayerId !== activeLayer.id) {
                    setSrError('Reopen the edit mask or clear the selection to start a new removal.');
                    return;
                  }
                  setSrError(null);
                  setSrProcessing(true);
                  setSrStage('removing_object');
                  setSrProgressPct(0);
                  setSrProgressStage('Reconstructing background...');
                  const ctrl = new AbortController();
                  srAbortRef.current = ctrl;
                  try {
                    // An update must reconstruct from the layer as it was before this card.
                    const source = edit ? { ...activeDoc, aiOperations: operations.slice(0, editIndex) } : activeDoc;
                    const workingCanvas = getWorkingLayerCanvas(source, activeLayer);
                    const op = await runSmartRemovePipeline({
                      layerCanvas: workingCanvas,
                      layerId: activeLayer.id,
                      selection,
                      mode: srPanelMode,
                      ...srPanelParameters,
                      variantCount: srVariantCount,
                      segmentationMethod: srMethod,
                      confidence: srConfidence ?? undefined,
                      prompt: edit?.prompt,
                      signal: ctrl.signal,
                      onProgress: (pct, stage) => {
                        setSrProgressPct(pct);
                        setSrProgressStage(stage);
                      },
                    });
                    ctrl.signal.throwIfAborted();
                    setSrConfidence(null);
                    setSrOriginalAiMask(null);
                    setSrStage('completed');
                    if (edit) {
                      setTabs((current) => current.map((doc) => {
                        if (doc.id !== activeDoc.id || doc.aiOperations !== operations ||
                            doc.layers !== activeDoc.layers || doc.selection !== selection) return doc;
                        return pushHistory({
                          ...replaceAiOperation(doc, edit.id, op),
                          selection: null,
                        }, 'Update Smart Remove');
                      }));
                      setSrRefinement((current) => current?.docId === activeDoc.id && current.operationId === edit.id ? null : current);
                    } else {
                      updateActiveDoc(
                        (d) => ({
                          ...d,
                          aiOperations: [...(d.aiOperations ?? []), op],
                          selection: null,
                        }),
                        'Smart Remove'
                      );
                    }
                  } catch (err) {
                    if (err instanceof DOMException && err.name === 'AbortError') {
                      setSrStage('cancelled');
                    } else {
                      setSrStage('failed');
                      setSrError(err instanceof Error ? err.message : 'Smart Remove failed');
                    }
                  } finally {
                    setSrProcessing(false);
                    srAbortRef.current = null;
                  }
                }}
                onCancelRemove={() => {
                  srAbortRef.current?.abort();
                }}
                onToggleOperation={(opId) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      aiOperations: (d.aiOperations ?? []).map((op) =>
                        op.id === opId ? { ...op, enabled: !op.enabled } : op
                      ),
                    }),
                    'Toggle AI Edit'
                  )
                }
                onSelectVariant={(opId, variantIdx) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      aiOperations: (d.aiOperations ?? []).map((op) =>
                        op.id === opId ? { ...op, activeVariantIndex: variantIdx } : op
                      ),
                    }),
                    'Switch AI Variant'
                  )
                }
                onRegenerateOperation={async (opId) => {
                  const op = activeDoc.aiOperations?.find((o) => o.id === opId);
                  const targetLayer = activeDoc.layers.find((l) => l.id === op?.targetLayerId);
                  if (!op || !targetLayer?.canvas) return;
                  const sel = combineSelections(
                    null,
                    op.maskData,
                    activeDoc.width,
                    activeDoc.height,
                    'replace'
                  );
                  if (!sel) return;
                  setSrProcessing(true);
                  setSrProgressPct(10);
                  setSrProgressStage('Regenerating...');
                  const ctrl = new AbortController();
                  srAbortRef.current = ctrl;
                  try {
                    const regen = await runSmartRemovePipeline({
                      layerCanvas: targetLayer.canvas,
                      layerId: targetLayer.id,
                      selection: sel,
                      mode: op.processingMode,
                      dilation: 0,
                      feather: 0,
                      includeShadow: false,
                      variantCount: srVariantCount,
                      segmentationMethod: op.segmentationMethod,
                      confidence: op.confidence,
                      signal: ctrl.signal,
                      onProgress: (pct, stage) => {
                        setSrProgressPct(pct);
                        setSrProgressStage(stage);
                      },
                    });
                    updateActiveDoc(
                      (d) => ({
                        ...d,
                        aiOperations: (d.aiOperations ?? []).map((o) =>
                          o.id === opId ? { ...regen, id: opId } : o
                        ),
                      }),
                      'Regenerate Smart Remove'
                    );
                  } catch (err) {
                    if (!(err instanceof DOMException && err.name === 'AbortError')) {
                      setSrError(err instanceof Error ? err.message : 'Regeneration failed');
                    }
                  } finally {
                    setSrProcessing(false);
                    srAbortRef.current = null;
                  }
                }}
                onRefineMaskFromOp={(opId) => {
                  const op = activeDoc.aiOperations?.find((o) => o.id === opId);
                  if (!op || !activeDoc.layers.some((layer) => layer.id === op.targetLayerId)) return;
                  const sel = combineSelections(
                    null,
                    op.maskData,
                    activeDoc.width,
                    activeDoc.height,
                    'replace'
                  );
                  if (sel) {
                    setActiveTool('smart-remove');
                    setSrShowMaskOverlay(true);
                    setSrOriginalAiMask(new Uint8Array(op.maskData));
                    setSrRefinement({
                      docId: activeDoc.id,
                      operationId: op.id,
                      parameters: { dilation: 0, feather: 0, includeShadow: false },
                      mode: op.processingMode,
                    });
                    setSrMethod('Edit Card Mask');
                    setSrConfidence(op.confidence ?? null);
                    setSrStage('selection_ready');
                    setSrError(null);
                    updateActiveDoc(
                      (d) => ({ ...d, activeLayerId: op.targetLayerId, selection: sel }),
                      'Load AI Mask for Refinement'
                    );
                  }
                }}
                onDeleteOperation={(opId) =>
                  updateActiveDoc(
                    (d) => ({
                      ...d,
                      aiOperations: (d.aiOperations ?? []).filter((op) => op.id !== opId),
                    }),
                    'Delete AI Edit'
                  )
                }
                onToggleBeforeAfter={() =>
                  updateActiveDoc((d) => ({ ...d, beforeAfter: !d.beforeAfter }))
                }
              />
                  )}
                </div>
              </div>
            )}

            {activeDoc && rightTab === 'history' && (
              <HistoryPanel
                doc={activeDoc}
                onJumpToHistory={(idx) =>
                  setTabs((prev) =>
                    prev.map((t) => (t.id === activeDoc.id ? applyHistoryIndex(t, idx) : t))
                  )
                }
              />
            )}

            {rightTab === 'color' && (
              <ColorPanel
                foregroundColor={foregroundColor}
                recentColors={recentColors}
                onSelectColor={pickColor}
              />
            )}
          </div>
        </aside>
      </div>

      {showNewModal && (
        <NewDocModal onClose={() => setShowNewModal(false)} onCreate={handleCreateNewDoc} />
      )}
      {showResizeModal && activeDoc && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ backgroundColor: '#232328', border: '1px solid #3f3f46', borderRadius: 8, padding: 16, width: 300 }}>
            <h3 style={{ margin: '0 0 10px 0', fontSize: 13, color: '#e4e4e7' }}>Resize Document</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Width (px)</span>
                <input
                  type="number"
                  min={16}
                  max={8192}
                  value={resizeWidth}
                  onChange={(e) => {
                    const nw = Math.max(16, Number(e.target.value));
                    setResizeWidth(nw);
                    if (resizeKeepAspect && activeDoc.width > 0) {
                      setResizeHeight(Math.max(16, Math.round((nw * activeDoc.height) / activeDoc.width)));
                    }
                  }}
                  style={{ width: 90, background: '#18181b', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 4, padding: '3px 6px' }}
                />
              </label>
              <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>Height (px)</span>
                <input
                  type="number"
                  min={16}
                  max={8192}
                  value={resizeHeight}
                  onChange={(e) => {
                    const nh = Math.max(16, Number(e.target.value));
                    setResizeHeight(nh);
                    if (resizeKeepAspect && activeDoc.height > 0) {
                      setResizeWidth(Math.max(16, Math.round((nh * activeDoc.width) / activeDoc.height)));
                    }
                  }}
                  style={{ width: 90, background: '#18181b', color: '#e4e4e7', border: '1px solid #3f3f46', borderRadius: 4, padding: '3px 6px' }}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={resizeKeepAspect} onChange={(e) => setResizeKeepAspect(e.target.checked)} />
                <span>Maintain Aspect Ratio</span>
              </label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button
                onClick={() => setShowResizeModal(false)}
                style={{ background: '#27272a', color: '#d4d4d8', border: '1px solid #3f3f46', borderRadius: 4, padding: '5px 10px', cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  updateActiveDoc((d) => resizeDocumentInDoc(d, resizeWidth, resizeHeight), 'Resize Document');
                  setShowResizeModal(false);
                }}
                style={{ background: '#2563eb', color: '#fff', border: '1px solid #3b82f6', borderRadius: 4, padding: '5px 10px', cursor: 'pointer' }}
              >
                Resize
              </button>
            </div>
          </div>
        </div>
      )}
      {showProjectsModal && (
        <ProjectsModal
          projects={savedProjects}
          onClose={() => setShowProjectsModal(false)}
          onEndSession={async () => {
            try {
              const result = await fetch('/api/session', { method: 'DELETE' });
              if (!result.ok) throw new Error();
              setTabs(prev => prev.map(tab => ({ ...tab, projectId: undefined })));
              setSavedProjects([]);
              setShowProjectsModal(false);
              setAutosaveStatus('Session ended');
            } catch { setAutosaveStatus('Could not end session'); }
          }}
          onLoad={handleLoadProject}
          onDelete={handleDeleteProject}
        />
      )}
    </div>
  );
}
