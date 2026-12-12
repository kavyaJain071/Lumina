import React, { useEffect, useRef, useState } from 'react';
import { compositeDocument, getWorkingLayerCanvas } from '../engine/compositor';
import { paintBrushDab } from '../engine/masking';
import {
  addToSelection,
  combineSelections,
  createEllipseMask,
  createMagicWandMask,
  createPolygonMask,
  createRectMask,
  deselectAt,
  isSelectedAt,
  paintSelectionDab,
  renderSelectionOverlay,
} from '../engine/selection';
import { segmentWithSam } from '../engine/smartRemove';
import { AiEditOperation, BrushSettings, DocumentTab, Layer, Point, SelectionMode, ToolId } from '../engine/types';
import {
  clientToImagePoint,
  isEditableElement,
  zoomAtViewportPoint,
} from '../engine/viewport';

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CanvasViewportProps {
  doc: DocumentTab;
  activeTool: ToolId;
  editingMask: boolean;
  brush: BrushSettings;
  selectionMode: SelectionMode;
  selectionFeather: number;
  wandTolerance: number;
  wandContiguous: boolean;
  cropAspect: string;
  pendingCrop: CropRect | null;
  onChangePendingCrop: (crop: CropRect | null) => void;
  onUpdateDoc: (updater: (d: DocumentTab) => DocumentTab, historyLabel?: string) => void;
  onSetZoomPan: (zoom: number, panX: number, panY: number) => void;
  onPickColor: (hex: string) => void;
  onDropFiles: (files: FileList) => void;
  smartRemoveSensitivity?: number;
  showSelectionMaskOverlay?: boolean;
  smartRemoveStatus?: { busy: boolean; stageLabel: string; onCancel?: () => void };
  onSmartRemoveSegmentStart?: () => AbortSignal;
  onSmartRemoveSegmentError?: (errMsg: string) => void;
  onSmartRemoveSegmented?: (confidence: number, method: string, rawMask?: Uint8Array) => void;
  maintainAspectRatio?: boolean;
  onCreateTextAt?: (pt: Point) => void;
  onEditTextLayer?: (layer: Layer) => void;
  measuredRelightOpId?: string;
  onRelightMeasured?: (op: AiEditOperation, processingTimeMs: number) => void;
}

export const CanvasViewport: React.FC<CanvasViewportProps> = ({
  doc,
  activeTool,
  editingMask,
  brush,
  selectionMode,
  selectionFeather,
  wandTolerance,
  wandContiguous,
  cropAspect,
  pendingCrop,
  onChangePendingCrop,
  onUpdateDoc,
  onSetZoomPan,
  onPickColor,
  onDropFiles,
  smartRemoveSensitivity = 36,
  showSelectionMaskOverlay = false,
  smartRemoveStatus,
  onSmartRemoveSegmentStart,
  onSmartRemoveSegmentError,
  onSmartRemoveSegmented,
  maintainAspectRatio = true,
  onCreateTextAt,
  onEditTextLayer,
  measuredRelightOpId,
  onRelightMeasured,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement>(null);
  const beforeCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);

  const [interactionMode, setInteractionMode] = useState<
    'idle' | 'pan' | 'move-layer' | 'transform-handle' | 'rotate-handle' | 'brush' | 'select-drag' | 'crop'
  >('idle');
  const transformDragRef = useRef<{
    handle: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';
    startPt: Point;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    origRot: number;
  } | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);
  const [lassoPoints, setLassoPoints] = useState<Point[]>([]);
  const [polyPoints, setPolyPoints] = useState<Point[]>([]);
  const [cursorDocPos, setCursorDocPos] = useState<Point | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const panOriginRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const layerOriginRef = useRef<{ x: number; y: number; lx: number; ly: number } | null>(null);
  const lastBrushPtRef = useRef<Point | null>(null);
  // Outlines of the objects tapped so far, so one can be dropped without its neighbours.
  const tappedObjectsRef = useRef<Uint8Array[]>([]);
  useEffect(() => {
    if (!doc.selection) tappedObjectsRef.current = [];
  }, [doc.selection]);
  const touchPointersRef = useRef<Map<number, Point>>(new Map());
  const pinchStartRef = useRef<{ dist: number; zoom: number; panX: number; panY: number; midX: number; midY: number } | null>(null);

  // Keep latest viewport values in a ref for the non-passive wheel listener
  const latestViewportRef = useRef({ zoom: doc.zoom, panX: doc.panX, panY: doc.panY });
  latestViewportRef.current = { zoom: doc.zoom, panX: doc.panX, panY: doc.panY };

  // Cleanly terminate any in-progress pointer interaction when switching tools
  useEffect(() => {
    setInteractionMode('idle');
    setDragStart(null);
    setDragCurrent(null);
    setLassoPoints([]);
    panOriginRef.current = null;
    layerOriginRef.current = null;
    lastBrushPtRef.current = null;
  }, [activeTool]);

  // Spacebar pan shortcut (ignores editable inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditableElement(e.target)) {
        e.preventDefault();
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Non-passive wheel listener on the canvas viewport container:
  // prevents browser page zoom (Ctrl+Wheel) & page scroll while zooming around cursor.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const vx = e.clientX - rect.left;
      const vy = e.clientY - rect.top;

      // Normalize wheel delta across mouse notches and trackpad pinch/scroll
      const rawDelta = -e.deltaY;
      const scaleFactor = e.ctrlKey ? Math.exp(rawDelta * 0.01) : Math.exp(rawDelta * 0.0018);
      const current = latestViewportRef.current;
      const next = zoomAtViewportPoint(
        current,
        current.zoom * scaleFactor,
        vx,
        vy,
        rect.width,
        rect.height
      );
      onSetZoomPan(next.zoom, next.panX, next.panY);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onSetZoomPan]);

  // Composite document ONLY when layers, dimensions, or beforeAfter toggle change
  // (NOT on zoom, pan, or selection changes!)
  useEffect(() => {
    const main = mainCanvasRef.current;
    if (!main) return;
    main.width = doc.width;
    main.height = doc.height;
    const ctx = main.getContext('2d')!;
    compositeDocument(doc, ctx, {
      relightMeasurement: measuredRelightOpId && onRelightMeasured
        ? { operationId: measuredRelightOpId, onMeasured: onRelightMeasured }
        : undefined,
    });

    if (doc.beforeAfter && beforeCanvasRef.current) {
      beforeCanvasRef.current.width = doc.width;
      beforeCanvasRef.current.height = doc.height;
      const bctx = beforeCanvasRef.current.getContext('2d')!;
      compositeDocument(doc, bctx, { skipAdjustments: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.layers, doc.aiOperations, doc.width, doc.height, doc.beforeAfter, measuredRelightOpId, onRelightMeasured]);

  // Animate marching ants & overlay previews (grid, mask rubylith, selection, lasso, crop)
  useEffect(() => {
    let animId = 0;
    let offset = 0;

    const drawOverlay = () => {
      const ov = overlayCanvasRef.current;
      if (!ov) return;
      if (ov.width !== doc.width || ov.height !== doc.height) {
        ov.width = doc.width;
        ov.height = doc.height;
      }
      const ctx = ov.getContext('2d')!;
      ctx.clearRect(0, 0, doc.width, doc.height);

      // 1. Selection marching ants + optional rubylith mask overlay + bounding box
      if (doc.selection?.active) {
        // Outline and tint go in one pass: putImageData replaces whatever was there.
        renderSelectionOverlay(ctx, doc.selection, offset, {
          tint: showSelectionMaskOverlay,
          edge: Math.max(1, Math.round(1.5 / doc.zoom)),
        });
      }

      // 2. Rubylith mask overlay if enabled on active layer
      const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (activeLayer?.mask?.showOverlay) {
        const mctx = activeLayer.mask.canvas.getContext('2d')!;
        const mImg = mctx.getImageData(0, 0, doc.width, doc.height);
        const ovImg = ctx.getImageData(0, 0, doc.width, doc.height);
        for (let i = 0; i < mImg.data.length; i += 4) {
          const val = activeLayer.mask.inverted ? 255 - mImg.data[i] : mImg.data[i];
          const hiddenAmount = (255 - val) / 255;
          if (hiddenAmount > 0.02) {
            ovImg.data[i] = Math.min(255, Math.round(ovImg.data[i] * 0.4 + 220 * 0.6));
            ovImg.data[i + 1] = Math.round(ovImg.data[i + 1] * 0.4);
            ovImg.data[i + 2] = Math.round(ovImg.data[i + 2] * 0.4);
            ovImg.data[i + 3] = Math.max(ovImg.data[i + 3], Math.round(hiddenAmount * 140));
          }
        }
        ctx.putImageData(ovImg, 0, 0);
      }

      // 3. Grid overlay
      if (doc.showGrid) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1;
        const step = 32;
        ctx.beginPath();
        for (let x = step; x < doc.width; x += step) {
          ctx.moveTo(x + 0.5, 0);
          ctx.lineTo(x + 0.5, doc.height);
        }
        for (let y = step; y < doc.height; y += step) {
          ctx.moveTo(0, y + 0.5);
          ctx.lineTo(doc.width, y + 0.5);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 4. Live Marquee / Lasso / Polygonal Lasso / Crop preview
      if ((interactionMode === 'select-drag' || interactionMode === 'crop') && dragStart && dragCurrent) {
        ctx.save();
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.5 / doc.zoom;
        ctx.setLineDash([5 / doc.zoom, 4 / doc.zoom]);
        if (activeTool === 'marquee-rect') {
          ctx.strokeRect(
            dragStart.x,
            dragStart.y,
            dragCurrent.x - dragStart.x,
            dragCurrent.y - dragStart.y
          );
        } else if (activeTool === 'marquee-ellipse') {
          const rx = Math.abs(dragCurrent.x - dragStart.x) / 2;
          const ry = Math.abs(dragCurrent.y - dragStart.y) / 2;
          const cx = Math.min(dragStart.x, dragCurrent.x) + rx;
          const cy = Math.min(dragStart.y, dragCurrent.y) + ry;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if ((activeTool === 'lasso' || activeTool === 'smart-remove') && lassoPoints.length > 1) {
          ctx.strokeStyle = activeTool === 'smart-remove' ? '#34d399' : '#60a5fa';
          ctx.lineWidth = (activeTool === 'smart-remove' ? 6 : 1.5) / doc.zoom;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(lassoPoints[0].x, lassoPoints[0].y);
          for (let i = 1; i < lassoPoints.length; i++) {
            ctx.lineTo(lassoPoints[i].x, lassoPoints[i].y);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      if (activeTool === 'polygonal-lasso' && polyPoints.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.5 / doc.zoom;
        ctx.beginPath();
        ctx.moveTo(polyPoints[0].x, polyPoints[0].y);
        for (let i = 1; i < polyPoints.length; i++) {
          ctx.lineTo(polyPoints[i].x, polyPoints[i].y);
        }
        if (cursorDocPos) {
          ctx.lineTo(cursorDocPos.x, cursorDocPos.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      if (pendingCrop) {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(0, 0, doc.width, doc.height);
        ctx.clearRect(pendingCrop.x, pendingCrop.y, pendingCrop.width, pendingCrop.height);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 / doc.zoom;
        ctx.strokeRect(pendingCrop.x, pendingCrop.y, pendingCrop.width, pendingCrop.height);

        // Rule of thirds inside crop
        ctx.strokeStyle = 'rgba(255,255,255,0.4)';
        ctx.lineWidth = 1 / doc.zoom;
        for (let i = 1; i <= 2; i++) {
          const vx = pendingCrop.x + (pendingCrop.width * i) / 3;
          const hy = pendingCrop.y + (pendingCrop.height * i) / 3;
          ctx.beginPath();
          ctx.moveTo(vx, pendingCrop.y);
          ctx.lineTo(vx, pendingCrop.y + pendingCrop.height);
          ctx.moveTo(pendingCrop.x, hy);
          ctx.lineTo(pendingCrop.x + pendingCrop.width, hy);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 4b. Transform handles for active layer when Move tool is selected
      if (activeTool === 'move') {
        const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
        if (activeLayer && !activeLayer.locked && (activeLayer.type === 'raster' || activeLayer.type === 'text')) {
          const lx = activeLayer.x;
          const ly = activeLayer.y;
          const lw = Math.max(1, activeLayer.width);
          const lh = Math.max(1, activeLayer.height);
          const cx = lx + lw / 2;
          const cy = ly + lh / 2;
          const rad = ((activeLayer.rotation ?? 0) * Math.PI) / 180;
          const hs = 7 / doc.zoom;
          const rotOffset = 22 / doc.zoom;

          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(rad);
          ctx.strokeStyle = '#3b82f6';
          ctx.lineWidth = 1.5 / doc.zoom;
          ctx.strokeRect(-lw / 2, -lh / 2, lw, lh);

          // Line to rotation handle
          ctx.beginPath();
          ctx.moveTo(0, -lh / 2);
          ctx.lineTo(0, -lh / 2 - rotOffset);
          ctx.stroke();

          // 8 resize handles
          const pts: [number, number][] = [
            [-lw / 2, -lh / 2],
            [0, -lh / 2],
            [lw / 2, -lh / 2],
            [lw / 2, 0],
            [lw / 2, lh / 2],
            [0, lh / 2],
            [-lw / 2, lh / 2],
            [-lw / 2, 0],
          ];
          for (const [hx, hy] of pts) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
            ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
          }

          // Rotation handle circle
          ctx.beginPath();
          ctx.arc(0, -lh / 2 - rotOffset, hs * 0.65, 0, Math.PI * 2);
          ctx.fillStyle = '#60a5fa';
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      // 5. Brush cursor preview
      if (
        cursorDocPos &&
        (activeTool === 'brush' ||
          activeTool === 'eraser' ||
          activeTool === 'mask-brush' ||
          activeTool === 'selection-brush-add' ||
          activeTool === 'selection-brush-sub')
      ) {
        ctx.save();
        ctx.strokeStyle =
          activeTool === 'selection-brush-add'
            ? '#60a5fa'
            : activeTool === 'selection-brush-sub'
              ? '#f87171'
              : 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1 / doc.zoom;
        ctx.beginPath();
        ctx.arc(cursorDocPos.x, cursorDocPos.y, brush.size / 2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      offset = (offset + 0.35) % 8;
      animId = requestAnimationFrame(drawOverlay);
    };

    animId = requestAnimationFrame(drawOverlay);
    return () => cancelAnimationFrame(animId);
  }, [
    doc,
    activeTool,
    interactionMode,
    dragStart,
    dragCurrent,
    lassoPoints,
    polyPoints,
    cursorDocPos,
    pendingCrop,
    brush.size,
    showSelectionMaskOverlay,
  ]);

  const clientToDoc = (clientX: number, clientY: number): Point => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return clientToImagePoint(
      clientX,
      clientY,
      { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      doc.width,
      doc.height,
      { zoom: doc.zoom, panX: doc.panX, panY: doc.panY }
    );
  };

  const snapVal = (v: number) => (doc.snapToGrid ? Math.round(v / 32) * 32 : Math.round(v));

  const applyBrushStroke = (pt: Point, isStart: boolean) => {
    if (activeTool === 'selection-brush-add' || activeTool === 'selection-brush-sub') {
      const mode = activeTool === 'selection-brush-add' ? 'add' : 'subtract';
      const pts = isStart || !lastBrushPtRef.current ? [pt] : interpolatePts(lastBrushPtRef.current, pt, Math.max(1, brush.size / 6));
      lastBrushPtRef.current = pt;
      onUpdateDoc((d) => {
        let nextSel = d.selection;
        for (const p of pts) {
          nextSel = paintSelectionDab(
            nextSel,
            d.width,
            d.height,
            p.x,
            p.y,
            brush.size,
            brush.hardness,
            brush.opacity,
            mode
          );
        }
        return { ...d, selection: nextSel };
      });
      return;
    }

    const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
    if (!activeLayer || activeLayer.locked) return;

    const paintingMask = activeTool === 'mask-brush' || editingMask;
    if (paintingMask) {
      if (!activeLayer.mask) return;
      const target = activeLayer.mask.canvas;
      const pts = isStart || !lastBrushPtRef.current ? [pt] : interpolatePts(lastBrushPtRef.current, pt, Math.max(1, brush.size / 6));
      for (const p of pts) {
        paintBrushDab(target, p.x, p.y, brush, { selection: doc.selection });
      }
      lastBrushPtRef.current = pt;
      onUpdateDoc((d) => ({ ...d, layers: [...d.layers] }));
      return;
    }

    if (activeLayer.type !== 'raster' || !activeLayer.canvas) return;
    const target = activeLayer.canvas;
    const lx = pt.x - activeLayer.x;
    const ly = pt.y - activeLayer.y;
    const prev = lastBrushPtRef.current
      ? { x: lastBrushPtRef.current.x - activeLayer.x, y: lastBrushPtRef.current.y - activeLayer.y }
      : { x: lx, y: ly };

    const pts = isStart ? [{ x: lx, y: ly }] : interpolatePts(prev, { x: lx, y: ly }, Math.max(1, brush.size / 6));
    for (const p of pts) {
      paintBrushDab(target, p.x, p.y, brush, {
        erase: activeTool === 'eraser',
        selection: doc.selection,
      });
    }
    lastBrushPtRef.current = pt;
    onUpdateDoc((d) => ({ ...d, layers: [...d.layers] }));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        pinchStartRef.current = {
          dist: Math.max(1, dist),
          zoom: doc.zoom,
          panX: doc.panX,
          panY: doc.panY,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
        };
        setInteractionMode('idle');
        return;
      }
    }

    if (e.button === 1 || spacePressed || activeTool === 'hand') {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      panOriginRef.current = { x: e.clientX, y: e.clientY, panX: doc.panX, panY: doc.panY };
      setInteractionMode('pan');
      return;
    }

    if (activeTool === 'none') {
      return;
    }

    if (activeTool === 'zoom') {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const factor = e.altKey ? 0.8 : 1.25;
      const next = zoomAtViewportPoint(
        { zoom: doc.zoom, panX: doc.panX, panY: doc.panY },
        doc.zoom * factor,
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height
      );
      onSetZoomPan(next.zoom, next.panX, next.panY);
      return;
    }

    const pt = clientToDoc(e.clientX, e.clientY);

    if (activeTool === 'eyedropper') {
      const main = mainCanvasRef.current;
      if (!main) return;
      const px = Math.max(0, Math.min(doc.width - 1, Math.floor(pt.x)));
      const py = Math.max(0, Math.min(doc.height - 1, Math.floor(pt.y)));
      const data = main.getContext('2d')!.getImageData(px, py, 1, 1).data;
      const hex = `#${[data[0], data[1], data[2]].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
      onPickColor(hex);
      return;
    }

    if (activeTool === 'magic-wand') {
      const main = mainCanvasRef.current;
      if (!main) return;
      const img = main.getContext('2d')!.getImageData(0, 0, doc.width, doc.height);
      const mask = createMagicWandMask(img, pt.x, pt.y, wandTolerance, wandContiguous);
      const nextSel = combineSelections(
        doc.selection,
        mask,
        doc.width,
        doc.height,
        selectionMode,
        selectionFeather
      );
      onUpdateDoc((d) => ({ ...d, selection: nextSel }), 'Magic Wand Selection');
      return;
    }

    if (activeTool === 'polygonal-lasso') {
      if (e.detail === 2 && polyPoints.length >= 3) {
        const mask = createPolygonMask(doc.width, doc.height, polyPoints);
        const nextSel = combineSelections(
          doc.selection,
          mask,
          doc.width,
          doc.height,
          selectionMode,
          selectionFeather
        );
        setPolyPoints([]);
        onUpdateDoc((d) => ({ ...d, selection: nextSel }), 'Polygonal Lasso Selection');
        return;
      }
      setPolyPoints((prev) => [...prev, pt]);
      return;
    }

    if (activeTool === 'text') {
      const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (
        e.detail === 2 &&
        activeLayer?.type === 'text' &&
        pt.x >= activeLayer.x &&
        pt.x <= activeLayer.x + activeLayer.width &&
        pt.y >= activeLayer.y &&
        pt.y <= activeLayer.y + activeLayer.height
      ) {
        onEditTextLayer?.(activeLayer);
        return;
      }
      onCreateTextAt?.(pt);
      return;
    }

    if (activeTool === 'move') {
      const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
      if (activeLayer && !activeLayer.locked) {
        if (
          e.detail === 2 &&
          activeLayer.type === 'text' &&
          pt.x >= activeLayer.x &&
          pt.x <= activeLayer.x + activeLayer.width &&
          pt.y >= activeLayer.y &&
          pt.y <= activeLayer.y + activeLayer.height
        ) {
          onEditTextLayer?.(activeLayer);
          return;
        }
        e.currentTarget.setPointerCapture?.(e.pointerId);

        const lw = Math.max(1, activeLayer.width);
        const lh = Math.max(1, activeLayer.height);
        const cx = activeLayer.x + lw / 2;
        const cy = activeLayer.y + lh / 2;
        const rad = ((activeLayer.rotation ?? 0) * Math.PI) / 180;
        const cos = Math.cos(-rad);
        const sin = Math.sin(-rad);
        const rx = (pt.x - cx) * cos - (pt.y - cy) * sin;
        const ry = (pt.x - cx) * sin + (pt.y - cy) * cos;
        const hitR = 11 / doc.zoom;
        const rotOffset = 22 / doc.zoom;

        const handlePositions: Array<['nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate', number, number]> = [
          ['rotate', 0, -lh / 2 - rotOffset],
          ['nw', -lw / 2, -lh / 2],
          ['n', 0, -lh / 2],
          ['ne', lw / 2, -lh / 2],
          ['e', lw / 2, 0],
          ['se', lw / 2, lh / 2],
          ['s', 0, lh / 2],
          ['sw', -lw / 2, lh / 2],
          ['w', -lw / 2, 0],
        ];
        const hit = handlePositions.find(([, hx, hy]) => Math.hypot(rx - hx, ry - hy) <= hitR);
        if (hit) {
          transformDragRef.current = {
            handle: hit[0],
            startPt: pt,
            origX: activeLayer.x,
            origY: activeLayer.y,
            origW: lw,
            origH: lh,
            origRot: activeLayer.rotation ?? 0,
          };
          setInteractionMode(hit[0] === 'rotate' ? 'rotate-handle' : 'transform-handle');
          return;
        }

        layerOriginRef.current = { x: pt.x, y: pt.y, lx: activeLayer.x, ly: activeLayer.y };
        setInteractionMode('move-layer');
      }
      return;
    }

    if (
      activeTool === 'brush' ||
      activeTool === 'eraser' ||
      activeTool === 'mask-brush' ||
      activeTool === 'selection-brush-add' ||
      activeTool === 'selection-brush-sub'
    ) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setInteractionMode('brush');
      applyBrushStroke(pt, true);
      return;
    }

    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragStart(pt);
    setDragCurrent(pt);
    if (activeTool === 'lasso' || activeTool === 'smart-remove') {
      setLassoPoints([pt]);
    }
    setInteractionMode(activeTool === 'crop' ? 'crop' : 'select-drag');
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch' && touchPointersRef.current.has(e.pointerId)) {
      touchPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointersRef.current.size === 2 && pinchStartRef.current && containerRef.current) {
        const pts = Array.from(touchPointersRef.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = containerRef.current.getBoundingClientRect();
        const scale = dist / pinchStartRef.current.dist;
        const next = zoomAtViewportPoint(
          {
            zoom: pinchStartRef.current.zoom,
            panX: pinchStartRef.current.panX + (midX - pinchStartRef.current.midX),
            panY: pinchStartRef.current.panY + (midY - pinchStartRef.current.midY),
          },
          pinchStartRef.current.zoom * scale,
          midX - rect.left,
          midY - rect.top,
          rect.width,
          rect.height
        );
        onSetZoomPan(next.zoom, next.panX, next.panY);
        return;
      }
    }

    const pt = clientToDoc(e.clientX, e.clientY);
    setCursorDocPos(pt);

    if (interactionMode === 'idle') return;

    if (interactionMode === 'pan' && panOriginRef.current) {
      const dx = e.clientX - panOriginRef.current.x;
      const dy = e.clientY - panOriginRef.current.y;
      onSetZoomPan(doc.zoom, panOriginRef.current.panX + dx, panOriginRef.current.panY + dy);
      return;
    }

    if (interactionMode === 'rotate-handle' && transformDragRef.current) {
      const { origX, origY, origW, origH } = transformDragRef.current;
      const cx = origX + origW / 2;
      const cy = origY + origH / 2;
      const deg = ((Math.atan2(pt.y - cy, pt.x - cx) * 180) / Math.PI + 90 + 360) % 360;
      const snappedDeg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
      onUpdateDoc((d) => ({
        ...d,
        layers: d.layers.map((l) => (l.id === d.activeLayerId ? { ...l, rotation: snappedDeg } : l)),
      }));
      return;
    }

    if (interactionMode === 'transform-handle' && transformDragRef.current) {
      const { handle, startPt, origX, origY, origW, origH } = transformDragRef.current;
      const dx = pt.x - startPt.x;
      const dy = pt.y - startPt.y;
      const keepRatio = e.shiftKey ? !maintainAspectRatio : maintainAspectRatio;
      const ratio = origW / Math.max(1, origH);

      let nx = origX;
      let ny = origY;
      let nw = origW;
      let nh = origH;

      if (handle.includes('e')) nw = Math.max(12, Math.round(origW + dx));
      if (handle.includes('s')) nh = Math.max(12, Math.round(origH + dy));
      if (handle.includes('w')) {
        nw = Math.max(12, Math.round(origW - dx));
        nx = Math.round(origX + (origW - nw));
      }
      if (handle.includes('n')) {
        nh = Math.max(12, Math.round(origH - dy));
        ny = Math.round(origY + (origH - nh));
      }

      const isCorner = handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
      if (isCorner && keepRatio) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          nh = Math.max(12, Math.round(nw / ratio));
          if (handle.includes('n')) ny = Math.round(origY + (origH - nh));
        } else {
          nw = Math.max(12, Math.round(nh * ratio));
          if (handle.includes('w')) nx = Math.round(origX + (origW - nw));
        }
      }

      onUpdateDoc((d) => ({
        ...d,
        layers: d.layers.map((l) => {
          if (l.id !== d.activeLayerId) return l;
          const baseW = l.canvas?.width || origW;
          const baseH = l.canvas?.height || origH;
          return {
            ...l,
            x: nx,
            y: ny,
            width: nw,
            height: nh,
            scaleX: Number((nw / baseW).toFixed(3)),
            scaleY: Number((nh / baseH).toFixed(3)),
          };
        }),
      }));
      return;
    }

    if (interactionMode === 'move-layer' && layerOriginRef.current) {
      const dx = pt.x - layerOriginRef.current.x;
      const dy = pt.y - layerOriginRef.current.y;
      const nx = snapVal(layerOriginRef.current.lx + dx);
      const ny = snapVal(layerOriginRef.current.ly + dy);
      onUpdateDoc((d) => ({
        ...d,
        layers: d.layers.map((l) => (l.id === d.activeLayerId ? { ...l, x: nx, y: ny } : l)),
      }));
      return;
    }

    if (interactionMode === 'brush') {
      applyBrushStroke(pt, false);
      return;
    }

    let current = pt;
    if (interactionMode === 'crop' && dragStart && cropAspect !== 'free') {
      const [rw, rh] = cropAspect.split(':').map(Number);
      const ratio = rw / rh;
      const w = pt.x - dragStart.x;
      const h = (Math.abs(w) / ratio) * (pt.y >= dragStart.y ? 1 : -1);
      current = { x: pt.x, y: dragStart.y + h };
    }

    setDragCurrent(current);
    if (activeTool === 'lasso' || activeTool === 'smart-remove') {
      setLassoPoints((prev) => [...prev, current]);
    } else if (interactionMode === 'crop' && dragStart) {
      const x = Math.max(0, Math.round(Math.min(dragStart.x, current.x)));
      const y = Math.max(0, Math.round(Math.min(dragStart.y, current.y)));
      const w = Math.min(doc.width - x, Math.round(Math.abs(current.x - dragStart.x)));
      const h = Math.min(doc.height - y, Math.round(Math.abs(current.y - dragStart.y)));
      if (w > 4 && h > 4) {
        onChangePendingCrop({ x, y, width: w, height: h });
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      touchPointersRef.current.delete(e.pointerId);
      if (touchPointersRef.current.size < 2) {
        pinchStartRef.current = null;
      }
    }

    if (interactionMode === 'idle') return;
    const prevMode = interactionMode;
    setInteractionMode('idle');

    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (prevMode === 'pan' && panOriginRef.current) {
      panOriginRef.current = null;
      return;
    }

    if (prevMode === 'transform-handle' && transformDragRef.current) {
      transformDragRef.current = null;
      onUpdateDoc((d) => d, 'Transform Layer');
      return;
    }

    if (prevMode === 'rotate-handle' && transformDragRef.current) {
      transformDragRef.current = null;
      onUpdateDoc((d) => d, 'Rotate Layer');
      return;
    }

    if (prevMode === 'move-layer' && layerOriginRef.current) {
      layerOriginRef.current = null;
      onUpdateDoc((d) => d, 'Move Layer');
      return;
    }

    if (prevMode === 'brush') {
      lastBrushPtRef.current = null;
      const label =
        activeTool === 'selection-brush-add'
          ? 'Refine Selection (+)'
          : activeTool === 'selection-brush-sub'
            ? 'Refine Selection (-)'
            : activeTool === 'mask-brush' || editingMask
              ? 'Paint Mask'
              : activeTool === 'eraser'
                ? 'Eraser Stroke'
                : 'Brush Stroke';
      onUpdateDoc((d) => d, label);
      return;
    }

    if (prevMode === 'select-drag' && dragStart && dragCurrent) {
      if (activeTool === 'marquee-rect') {
        const mask = createRectMask(
          doc.width,
          doc.height,
          dragStart.x,
          dragStart.y,
          dragCurrent.x - dragStart.x,
          dragCurrent.y - dragStart.y
        );
        const nextSel = combineSelections(
          doc.selection,
          mask,
          doc.width,
          doc.height,
          selectionMode,
          selectionFeather
        );
        onUpdateDoc((d) => ({ ...d, selection: nextSel }), 'Rectangular Selection');
      } else if (activeTool === 'marquee-ellipse') {
        const mask = createEllipseMask(
          doc.width,
          doc.height,
          dragStart.x,
          dragStart.y,
          dragCurrent.x - dragStart.x,
          dragCurrent.y - dragStart.y
        );
        const nextSel = combineSelections(
          doc.selection,
          mask,
          doc.width,
          doc.height,
          selectionMode,
          selectionFeather
        );
        onUpdateDoc((d) => ({ ...d, selection: nextSel }), 'Elliptical Selection');
      } else if (activeTool === 'lasso' && lassoPoints.length >= 3) {
        const mask = createPolygonMask(doc.width, doc.height, lassoPoints);
        const nextSel = combineSelections(
          doc.selection,
          mask,
          doc.width,
          doc.height,
          selectionMode,
          selectionFeather
        );
        onUpdateDoc((d) => ({ ...d, selection: nextSel }), 'Lasso Selection');
      } else if (activeTool === 'smart-remove') {
        const activeLayer = doc.layers.find((l) => l.id === doc.activeLayerId);
        if (activeLayer?.canvas) {
          const isNegative = selectionMode === 'subtract';
          const label: 1 | 0 = isNegative ? 0 : 1;
          const pts = (() => {
            if (lassoPoints.length <= 2) {
              return [{ x: dragStart.x, y: dragStart.y, label }];
            }
            const maxPts = 6;
            const step = Math.max(1, Math.floor((lassoPoints.length - 1) / (maxPts - 1)));
            const sampled: { x: number; y: number; label: 1 | 0 }[] = [];
            for (let i = 0; i < lassoPoints.length && sampled.length < maxPts; i += step) {
              sampled.push({ x: lassoPoints[i].x, y: lassoPoints[i].y, label });
            }
            return sampled;
          })();
          // Tapping collects objects; tapping a highlighted one drops it again.
          const collects = selectionMode === 'replace' || selectionMode === 'add';
          if (selectionMode === 'replace' && lassoPoints.length <= 2 && isSelectedAt(doc.selection, dragStart.x, dragStart.y)) {
            const rest = deselectAt(doc.selection!, dragStart.x, dragStart.y, tappedObjectsRef.current);
            tappedObjectsRef.current = rest.objects;
            onUpdateDoc((d) => ({ ...d, selection: rest.selection }), 'Deselect Object');
            setDragStart(null);
            setDragCurrent(null);
            setLassoPoints([]);
            return;
          }
          const segSignal = onSmartRemoveSegmentStart?.();
          const workingCanvas = getWorkingLayerCanvas(doc, activeLayer);
          segmentWithSam({ layerCanvas: workingCanvas, points: pts, signal: segSignal })
            .then((samRes) => {
              if (segSignal?.aborted) return;
              const best = samRes.candidates[0];
              if (!best) {
                onSmartRemoveSegmentError?.('SAM returned no object mask at that point. Try clicking directly on the object.');
                return;
              }
              if (collects) tappedObjectsRef.current = [...tappedObjectsRef.current, best.mask];
              onSmartRemoveSegmented?.(best.confidence, `${samRes.modelUsed} (${samRes.device})`, best.mask);
              // Read the selection now, not when tapped: an earlier tap may have landed since.
              onUpdateDoc(
                (d) => ({
                  ...d,
                  selection: collects
                    ? addToSelection(d.selection, best.mask, d.width, d.height, selectionFeather)
                    : combineSelections(d.selection, best.mask, d.width, d.height, selectionMode, selectionFeather),
                }),
                'SAM Object Selection'
              );
            })
            .catch((err) => {
              if (err instanceof DOMException && err.name === 'AbortError') return;
              const msg = err instanceof Error ? err.message : String(err);
              console.error('[SmartRemove] SAM segmentation failed:', err);
              onSmartRemoveSegmentError?.(msg);
            });
        }
      }
    }

    setDragStart(null);
    setDragCurrent(null);
    setLassoPoints([]);
  };

  const cursorStyle =
    interactionMode === 'pan'
      ? 'grabbing'
      : spacePressed || activeTool === 'hand'
        ? 'grab'
        : activeTool === 'zoom'
          ? 'zoom-in'
          : activeTool === 'move'
            ? 'move'
            : activeTool === 'none'
              ? 'default'
              : 'crosshair';

  return (
    <div
      ref={containerRef}
      data-testid="canvas-viewport"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) {
          onDropFiles(e.dataTransfer.files);
        }
      }}
      style={{
        flex: 1,
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: '#141417',
        cursor: cursorStyle,
        touchAction: 'none',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* Rulers */}
      {doc.showRulers && (
        <>
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 18,
              right: 0,
              height: 18,
              backgroundColor: '#202024',
              borderBottom: '1px solid #303036',
              zIndex: 10,
              display: 'flex',
              alignItems: 'center',
              fontSize: 9,
              color: '#71717a',
              paddingLeft: 8,
            }}
          >
            0 — {doc.width}px ({Math.round(doc.zoom * 100)}%)
          </div>
          <div
            style={{
              position: 'absolute',
              top: 18,
              left: 0,
              bottom: 0,
              width: 18,
              backgroundColor: '#202024',
              borderRight: '1px solid #303036',
              zIndex: 10,
              writingMode: 'vertical-rl',
              transform: 'rotate(180deg)',
              display: 'flex',
              alignItems: 'center',
              fontSize: 9,
              color: '#71717a',
              paddingTop: 8,
            }}
          >
            0 — {doc.height}px
          </div>
        </>
      )}

      {/* Transformed Document Surface */}
      <div
        className="checkerboard"
        style={{
          position: 'relative',
          width: doc.width,
          height: doc.height,
          transform: `translate(${doc.panX}px, ${doc.panY}px) scale(${doc.zoom})`,
          transformOrigin: 'center center',
          boxShadow: '0 20px 60px rgba(0,0,0,0.65)',
          flexShrink: 0,
        }}
      >
        <canvas
          ref={mainCanvasRef}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        />

        {doc.beforeAfter && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              width: `${doc.beforeAfterSplit}%`,
              overflow: 'hidden',
              borderRight: '2px solid #3b82f6',
              pointerEvents: 'none',
            }}
          >
            <canvas
              ref={beforeCanvasRef}
              style={{ width: doc.width, height: doc.height, display: 'block' }}
            />
            <span
              style={{
                position: 'absolute',
                top: 8,
                left: 8,
                background: 'rgba(0,0,0,0.7)',
                color: '#fff',
                padding: '2px 6px',
                borderRadius: 3,
                fontSize: 10,
              }}
            >
              BEFORE
            </span>
          </div>
        )}

        <canvas
          ref={overlayCanvasRef}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
        />
      </div>

      {/* Smart Remove Live Canvas Status Pill */}
      {smartRemoveStatus?.busy && (
        <div
          data-testid="smart-remove-canvas-loader"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 26,
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: 'rgba(24,24,27,0.94)',
            border: '1px solid #3b82f6',
            borderRadius: 20,
            padding: '6px 12px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            zIndex: 25,
            boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
          }}
        >
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              border: '2px solid #3b82f6',
              borderTopColor: 'transparent',
              display: 'inline-block',
              animation: 'spin 0.8s linear infinite',
            }}
          />
          <span style={{ fontSize: 11, fontWeight: 600, color: '#e4e4e7' }}>
            {smartRemoveStatus.stageLabel}
          </span>
          {smartRemoveStatus.onCancel && (
            <button
              type="button"
              onClick={smartRemoveStatus.onCancel}
              style={{
                background: '#7f1d1d',
                border: '1px solid #ef4444',
                color: '#fecaca',
                borderRadius: 10,
                padding: '2px 8px',
                fontSize: 10,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
          )}
        </div>
      )}

      {/* Before/After Split Slider */}
      {doc.beforeAfter && (
        <div
          style={{
            position: 'absolute',
            bottom: 16,
            left: '50%',
            transform: 'translateX(-50%)',
            backgroundColor: 'rgba(24,24,27,0.9)',
            border: '1px solid #3f3f46',
            borderRadius: 6,
            padding: '4px 10px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            zIndex: 20,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span style={{ fontSize: 10, color: '#a1a1aa' }}>Before / After Split</span>
          <input
            type="range"
            min={0}
            max={100}
            value={doc.beforeAfterSplit}
            onChange={(e) => onUpdateDoc((d) => ({ ...d, beforeAfterSplit: Number(e.target.value) }))}
            style={{ width: 120 }}
          />
        </div>
      )}

      {/* Drag & Drop Overlay */}
      {dragOver && (
        <div
          style={{
            position: 'absolute',
            inset: 12,
            border: '2px dashed #3b82f6',
            backgroundColor: 'rgba(59,130,246,0.12)',
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 15,
            fontWeight: 600,
            color: '#93c5fd',
            zIndex: 30,
            pointerEvents: 'none',
          }}
        >
          Drop image to add as a new layer
        </div>
      )}
    </div>
  );
};

function interpolatePts(a: Point, b: Point, step: number): Point[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= step) return [b];
  const count = Math.ceil(dist / step);
  const pts: Point[] = [];
  for (let i = 1; i <= count; i++) {
    pts.push({
      x: a.x + (dx * i) / count,
      y: a.y + (dy * i) / count,
    });
  }
  return pts;
}
