import { Point } from './types';

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 16;

export interface ViewportState {
  zoom: number;
  panX: number;
  panY: number;
}

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/**
 * Converts browser client coordinates (clientX, clientY) to image-space pixel coordinates
 * using the single-source-of-truth viewport transform.
 */
export function clientToImagePoint(
  clientX: number,
  clientY: number,
  viewportRect: ViewportRect,
  docWidth: number,
  docHeight: number,
  viewport: ViewportState
): Point {
  const vx = clientX - viewportRect.left;
  const vy = clientY - viewportRect.top;
  return viewportToImagePoint(vx, vy, viewportRect.width, viewportRect.height, docWidth, docHeight, viewport);
}

/**
 * Converts viewport-local coordinates (vx, vy) to image-space pixel coordinates.
 */
export function viewportToImagePoint(
  vx: number,
  vy: number,
  viewWidth: number,
  viewHeight: number,
  docWidth: number,
  docHeight: number,
  viewport: ViewportState
): Point {
  const cx = viewWidth / 2;
  const cy = viewHeight / 2;
  return {
    x: docWidth / 2 + (vx - cx - viewport.panX) / viewport.zoom,
    y: docHeight / 2 + (vy - cy - viewport.panY) / viewport.zoom,
  };
}

/**
 * Converts image-space pixel coordinates to viewport-local coordinates.
 */
export function imageToViewportPoint(
  ix: number,
  iy: number,
  viewWidth: number,
  viewHeight: number,
  docWidth: number,
  docHeight: number,
  viewport: ViewportState
): Point {
  const cx = viewWidth / 2;
  const cy = viewHeight / 2;
  return {
    x: cx + viewport.panX + (ix - docWidth / 2) * viewport.zoom,
    y: cy + viewport.panY + (iy - docHeight / 2) * viewport.zoom,
  };
}

/**
 * Computes a new ViewportState when zooming to `targetZoom` anchored at a viewport-local point (vx, vy).
 * The image coordinate under (vx, vy) remains stationary on screen.
 */
export function zoomAtViewportPoint(
  current: ViewportState,
  targetZoom: number,
  vx: number,
  vy: number,
  viewWidth: number,
  viewHeight: number
): ViewportState {
  const nextZoom = clampZoom(targetZoom);
  if (Math.abs(nextZoom - current.zoom) < 1e-6) return current;

  const cx = viewWidth / 2;
  const cy = viewHeight / 2;
  const ratio = nextZoom / current.zoom;

  const panX = vx - cx - (vx - cx - current.panX) * ratio;
  const panY = vy - cy - (vy - cy - current.panY) * ratio;

  return {
    zoom: nextZoom,
    panX,
    panY,
  };
}

/**
 * Computes a new ViewportState when zooming around the viewport center.
 */
export function zoomAtCenter(current: ViewportState, targetZoom: number): ViewportState {
  const nextZoom = clampZoom(targetZoom);
  if (Math.abs(nextZoom - current.zoom) < 1e-6) return current;
  const ratio = nextZoom / current.zoom;
  return {
    zoom: nextZoom,
    panX: current.panX * ratio,
    panY: current.panY * ratio,
  };
}

/**
 * Computes zoom and pan to fit the entire document within the workspace viewport.
 */
export function fitToScreenViewport(
  docWidth: number,
  docHeight: number,
  viewWidth: number,
  viewHeight: number,
  padding = 48
): ViewportState {
  const availW = Math.max(64, viewWidth - padding);
  const availH = Math.max(64, viewHeight - padding);
  const zoom = clampZoom(Math.min(availW / docWidth, availH / docHeight));
  return { zoom, panX: 0, panY: 0 };
}

/**
 * Computes zoom and pan to fit the document width within the workspace viewport.
 */
export function fitToWidthViewport(
  docWidth: number,
  viewWidth: number,
  padding = 48
): ViewportState {
  const availW = Math.max(64, viewWidth - padding);
  const zoom = clampZoom(availW / docWidth);
  return { zoom, panX: 0, panY: 0 };
}

/**
 * Returns 100% actual-size centered viewport.
 */
export function actualSizeViewport(): ViewportState {
  return { zoom: 1, panX: 0, panY: 0 };
}

/**
 * Determines whether a keyboard shortcut target is an editable form control
 * where editor shortcuts should not hijack user typing.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}
