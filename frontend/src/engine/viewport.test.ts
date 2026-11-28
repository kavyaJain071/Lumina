import { describe, expect, it } from 'vitest';
import {
  actualSizeViewport,
  clampZoom,
  clientToImagePoint,
  fitToScreenViewport,
  fitToWidthViewport,
  imageToViewportPoint,
  MAX_ZOOM,
  MIN_ZOOM,
  viewportToImagePoint,
  zoomAtCenter,
  zoomAtViewportPoint,
} from './viewport';
import { combineSelections, createRectMask } from './selection';

describe('Viewport & Coordinate Transform Engine', () => {
  it('clamps zoom within MIN_ZOOM and MAX_ZOOM', () => {
    expect(clampZoom(0.001)).toBe(MIN_ZOOM);
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(2.5)).toBe(2.5);
  });

  it('keeps the image point under the cursor stationary during zoom-to-cursor', () => {
    const viewW = 1000;
    const viewH = 800;
    const docW = 1200;
    const docH = 900;
    const cursorVx = 720;
    const cursorVy = 260;

    const initial = { zoom: 1, panX: 40, panY: -30 };
    const beforeImgPt = viewportToImagePoint(cursorVx, cursorVy, viewW, viewH, docW, docH, initial);

    const zoomedIn = zoomAtViewportPoint(initial, 2.5, cursorVx, cursorVy, viewW, viewH);
    const afterImgPt = viewportToImagePoint(cursorVx, cursorVy, viewW, viewH, docW, docH, zoomedIn);

    expect(afterImgPt.x).toBeCloseTo(beforeImgPt.x, 5);
    expect(afterImgPt.y).toBeCloseTo(beforeImgPt.y, 5);

    const zoomedOut = zoomAtViewportPoint(zoomedIn, 0.4, cursorVx, cursorVy, viewW, viewH);
    const afterOutImgPt = viewportToImagePoint(cursorVx, cursorVy, viewW, viewH, docW, docH, zoomedOut);

    expect(afterOutImgPt.x).toBeCloseTo(beforeImgPt.x, 5);
    expect(afterOutImgPt.y).toBeCloseTo(beforeImgPt.y, 5);
  });

  it('transforms accurately between client, viewport, and image coordinates at all zoom levels', () => {
    const rect = { left: 44, top: 70, width: 1000, height: 700 };
    const docW = 800;
    const docH = 600;

    for (const zoom of [0.25, 0.75, 1, 2, 4]) {
      const vp = { zoom, panX: 120, panY: -80 };
      const imgPt = clientToImagePoint(400, 350, rect, docW, docH, vp);
      const backToVp = imageToViewportPoint(imgPt.x, imgPt.y, rect.width, rect.height, docW, docH, vp);
      expect(backToVp.x).toBeCloseTo(400 - rect.left, 5);
      expect(backToVp.y).toBeCloseTo(350 - rect.top, 5);
    }
  });

  it('computes fit-to-screen, fit-to-width, actual-size, and zoom-at-center correctly', () => {
    const fit = fitToScreenViewport(2000, 1000, 1048, 648, 48);
    expect(fit.zoom).toBeCloseTo(0.5, 5);
    expect(fit.panX).toBe(0);
    expect(fit.panY).toBe(0);

    const fitW = fitToWidthViewport(2000, 1048, 48);
    expect(fitW.zoom).toBeCloseTo(0.5, 5);

    const actual = actualSizeViewport();
    expect(actual).toEqual({ zoom: 1, panX: 0, panY: 0 });

    const centered = zoomAtCenter({ zoom: 1, panX: 50, panY: -20 }, 2);
    expect(centered).toEqual({ zoom: 2, panX: 100, panY: -40 });
  });

  it('preserves selection image-space geometry regardless of viewport zoom/pan', () => {
    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const docW = 400;
    const docH = 300;
    const vp = { zoom: 2, panX: -60, panY: 40 };

    // Two client points that correspond to (100, 50) and (200, 150) in image space
    const p1Vp = imageToViewportPoint(100, 50, rect.width, rect.height, docW, docH, vp);
    const p2Vp = imageToViewportPoint(200, 150, rect.width, rect.height, docW, docH, vp);

    const p1Img = clientToImagePoint(p1Vp.x, p1Vp.y, rect, docW, docH, vp);
    const p2Img = clientToImagePoint(p2Vp.x, p2Vp.y, rect, docW, docH, vp);

    const mask = createRectMask(docW, docH, p1Img.x, p1Img.y, p2Img.x - p1Img.x, p2Img.y - p1Img.y);
    const sel = combineSelections(null, mask, docW, docH, 'replace');
    expect(sel?.bounds).toEqual({ x: 100, y: 50, width: 101, height: 101 });
  });
});
