import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AdjustmentsPanel } from './components/AdjustmentsPanel';
import { CanvasViewport, CropRect } from './components/CanvasViewport';
import { ColorPanel } from './components/ColorPanel';
import { ChatThread } from './components/chat/ChatThread';
import { CommandBar } from './components/chat/CommandBar';
import { ExportSheet } from './components/chat/ExportSheet';
import { ConversationalPanel } from './components/ConversationalPanel';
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
import { replaceRelightMask } from './engine/operationPlanner';
import { suggestEdits } from './engine/suggestions';
import { useConversation } from './hooks/useConversation';
import {
  fetchProvidersStatus,
  fetchSlmStatus,
  ProviderStatusResponse,
  setAiProviderMode,
  SlmStatus,
} from './engine/slmClient';
import { getOrAnalyzeVisualContext, VisualContext } from './engine/visualContext';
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
  DEFAULT_ADJUSTMENTS,
  DocumentTab,
  InpaintMode,
  Layer,
  SelectionMode,
  SmartRemoveStage,
  ToolId,
} from './engine/types';

const SAMPLES = [
  { file: 'desk.jpg', label: 'Desk' },
  { file: 'beach.jpg', label: 'Beach' },
  { file: 'lake.jpg', label: 'Lake' },
];

export default function App() {
  const [tabs, setTabs] = useState<DocumentTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [proMode, setProMode] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [areaTool, setAreaTool] = useState<ToolId>('smart-remove');
  const [aiOffline, setAiOffline] = useState(false);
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
  const [srVariantCount, setSrVariantCount] = useState(1);
  const [srConfidence, setSrConfidence] = useState<number | null>(null);
  const [srMethod, setSrMethod] = useState('Manual / Selection Mask');
  const [srProcessing, setSrProcessing] = useState(false);
  const [srSegmenting, setSrSegmenting] = useState(false);
  const [srStage, setSrStage] = useState<SmartRemoveStage>('idle');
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

  // Keep checking while the AI service is starting or unreachable.
  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const check = async () => {
      // The gateway answers even when the AI service is down, and says so in `details`.
      const reachable = await fetch('/api/ai/slm/status').then(
        async (r) => r.ok && !(await r.json()).details,
        () => false
      );
      if (stopped) return;
      setAiOffline(!reachable);
      if (reachable) {
        fetchSlmStatus().then(setSlmStatus);
        fetchProvidersStatus().then(setProviderStatus);
      } else {
        timer = window.setTimeout(check, 5000);
      }
    };
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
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
    if (!activeDoc || !relightDraft || relightDraft.docId !== activeDoc.id || !proMode ||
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
  }, [activeDoc, relightDraft, proMode, rightTab, aiSubTab]);
  useEffect(() => {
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
    setVisualContext(null);
    setAreaTool('smart-remove');
    setSrOriginalAiMask(null);
    setSrRefinement(null);
  }, [activeTabId]);

  // With nothing selected, the next tap starts a new set of objects.
  useEffect(() => {
    if (!activeDoc?.selection) setSrOriginalAiMask(null);
  }, [activeDoc?.selection]);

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

  const conversation = useConversation({
    doc: activeDoc,
    setTabs,
    inpaintMode,
    useLanguageModel: Boolean(slmStatus?.enabled || providerStatus?.textReader),
    remoteGpu: providerStatus?.remoteGpu ?? false,
    onUndo: handleUndo,
    onRedo: handleRedo,
    onAskForArea: useCallback(() => {
      setActiveTool('smart-remove');
      setAreaTool('smart-remove');
      setSrShowMaskOverlay(true);
    }, []),
  });

  const chatRelightPreview = !proMode || (rightTab === 'ai' && aiSubTab === 'conversational') ? conversation.reviewDoc : null;

  // A mask being refined is measured as its preview; otherwise the latest edit is.
  const measuredRelightOpId = relightPreview?.canApply ? relightPreview.result.id : conversation.lastOpId;
  const loggedOpsRef = useRef(new Set<string>());
  useEffect(() => {
    const measurement = relightMeasurementRef.current;
    if (!measurement || measurement.op.id !== conversation.lastOpId) return;
    if (loggedOpsRef.current.has(measurement.op.id)) return;
    loggedOpsRef.current.add(measurement.op.id);
    acceptRelightMeasurement(measurement.op, 'apply');
  }, [activeDoc?.aiOperations, conversation.lastOpId]);

  // Photo summary for suggestions and questions. Where photos go to a cloud service to
  // be described, it is only made on request, so opening a photo never sends it anywhere.
  const photoLayer = activeDoc?.layers.find((l) => l.id === activeDoc.activeLayerId);
  const activeSignature = activeDoc && photoLayer?.canvas ? getLayerStateSignature(activeDoc, photoLayer.id) : '';
  useEffect(() => {
    if (!activeDoc || !photoLayer?.canvas || providerStatus?.cloudVision !== false) return;
    const controller = new AbortController();
    getOrAnalyzeVisualContext(
      activeDoc.id,
      activeSignature,
      getWorkingLayerCanvas(activeDoc, photoLayer),
      controller.signal
    ).then(setVisualContext, () => {});
    return () => controller.abort();
  }, [activeDoc?.id, activeSignature, providerStatus?.cloudVision]);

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

  const handleOpenImageFiles = (files: FileList | File[]) => {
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
          const fitZoom = fitToScreenViewport(
            img.width,
            img.height,
            viewport?.clientWidth || window.innerWidth,
            viewport?.clientHeight || window.innerHeight * 0.55
          ).zoom;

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
            showRulers: false,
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

  const openSample = async (file: string) => {
    try {
      const res = await fetch(`/samples/${file}`);
      if (!res.ok) throw new Error();
      handleOpenImageFiles([new File([await res.blob()], file, { type: 'image/jpeg' })]);
    } catch {
      setImportError('Could not open the sample photo.');
    }
  };

  // In the simple view the whole photo stays visible as the screen or chat changes size.
  const fitKey = activeDoc && !proMode ? `${activeDoc.id}:${activeDoc.width}x${activeDoc.height}` : '';
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('[data-testid="canvas-viewport"]');
    if (!fitKey || !el) return;
    const observer = new ResizeObserver(() => {
      setTabs((tabs) =>
        tabs.map((t) =>
          t.id === activeTabId && el.clientWidth && el.clientHeight
            ? { ...t, ...fitToScreenViewport(t.width, t.height, el.clientWidth, el.clientHeight) }
            : t
        )
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [fitKey, activeTabId]);

  const showEditArea = (op: AiEditOperation) => {
    if (!activeDoc || op.maskData.length !== activeDoc.width * activeDoc.height) return;
    const selection = combineSelections(null, op.maskData, activeDoc.width, activeDoc.height, 'replace');
    updateActiveDoc((d) => ({ ...d, selection }));
  };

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

      {!proMode && (
        <header className="simple-top">
          <strong>Lumina</strong>
          <button type="button" onClick={() => fileInputRef.current?.click()}>Open</button>
          <button type="button" onClick={handleUndo} disabled={!activeDoc || activeDoc.historyIndex <= 0}>Undo</button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!activeDoc || activeDoc.historyIndex >= activeDoc.history.length - 1}
          >
            Redo
          </button>
          <button
            type="button"
            disabled={!activeDoc}
            aria-pressed={comparing}
            title="Hold to see the original"
            onPointerDown={() => setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setComparing(true)}
            onKeyUp={() => setComparing(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            Compare
          </button>
          <button type="button" disabled={!activeDoc} onClick={() => setShowExport(true)}>Export</button>
          <button type="button" onClick={() => setProMode(true)}>Pro</button>
        </header>
      )}
      {proMode && <TopBar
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
      />}

      {aiOffline && (
        <div className="banner" role="status">
          Connecting to the AI service… You can open photos now; AI edits work once it is ready.
        </div>
      )}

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
      {proMode && <div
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
        <button type="button" className="exit-pro" onClick={() => setProMode(false)}>
          Simple view
        </button>
      </div>}

      {/* Main Workspace */}
      <div className={proMode ? 'lumina-workspace' : 'simple-workspace'}>
        {proMode && <LeftToolbar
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
        />}

        {activeDoc ? (
          <CanvasViewport
            doc={comparing ? { ...activeDoc, aiOperations: [], selection: null } : chatRelightPreview ?? relightPreview?.doc ?? activeDoc}
            measuredRelightOpId={measuredRelightOpId}
            onRelightMeasured={onRelightMeasured}
            activeTool={
              chatRelightPreview || (relightPreview && activeTool !== 'hand' && activeTool !== 'zoom')
                ? 'none'
                : proMode ? activeTool : areaTool
            }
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
            showSelectionMaskOverlay={!proMode || Boolean(chatRelightPreview || relightPreview) || srShowMaskOverlay}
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
              let ctrl = srSegAbortRef.current;
              if (!ctrl || ctrl.signal.aborted) {
                ctrl = new AbortController();
                srSegAbortRef.current = ctrl;
              }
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
              setSrOriginalAiMask((previous) => {
                if (!rawMask) return null;
                if (previous?.length !== rawMask.length) return new Uint8Array(rawMask);
                return previous.map((value, i) => Math.max(value, rawMask[i]));
              });
              setSrError(null);
            }}
          />
        ) : (
          <div className="welcome" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
            e.preventDefault();
            if (e.dataTransfer.files.length) handleOpenImageFiles(e.dataTransfer.files);
          }}>
            <h1>Edit photos by asking</h1>
            <p>Open a photo, then say what you want changed.</p>
            <button type="button" className="primary" onClick={() => fileInputRef.current?.click()}>
              Open a photo
            </button>
            <p>Or try a sample:</p>
            <div className="welcome-samples">
              {SAMPLES.map(({ file, label }) => (
                <button key={file} type="button" onClick={() => void openSample(file)}>
                  <img src={`/samples/${file}`} alt="" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {!proMode && activeDoc && (
          <aside className="chat-panel">
            <ChatThread doc={activeDoc} conversation={conversation} onShowArea={showEditArea} />
            <CommandBar
              conversation={conversation}
              suggestions={conversation.messages.length === 0 ? suggestEdits(visualContext) : []}
              areaTool={areaTool}
              onAreaTool={setAreaTool}
              onMorphSelection={handleMorphSelection}
              selectionDocId={activeDoc.selection?.active ? activeDoc.id : undefined}
            />
          </aside>
        )}

        {/* Right Sidebar */}
        {proMode && <aside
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
                    <div className="pro-chat">
                    <ChatThread doc={activeDoc} conversation={conversation} onShowArea={showEditArea} />
                    <CommandBar conversation={conversation} suggestions={[]} onMorphSelection={handleMorphSelection} />
                    <ConversationalPanel
                      doc={activeDoc}
                      providerStatus={providerStatus}
                      onChangeProviderMode={async (mode) => {
                        const updated = await setAiProviderMode(mode);
                        if (updated) setProviderStatus(updated);
                      }}
                      visualContext={visualContext}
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
                        if (op.kind === 'relight' && op.conversational && !op.conversational.isPreview &&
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
                    </div>
                  ) : (
                    <SmartRemovePanel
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
        </aside>}
      </div>

      {showExport && activeDoc && (
        <ExportSheet doc={activeDoc} onClose={() => setShowExport(false)} onSaveProject={handleSaveProject} />
      )}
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
