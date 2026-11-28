# Lumina Studio — Web-Based Photo Editor (Phase 1)

A modular, non-destructive browser-based photo editor inspired by Photoshop, built with **React + TypeScript** (frontend) and **Node.js + TypeScript** (backend).

## Phase 1 Scope
- **Workspace**: Dark-themed Photoshop-inspired UI with central canvas, left vertical toolbar, top contextual options bar, right sidebar (Layers, Properties/Adjustments, History, Color), zoom/pan/fit-to-screen, rulers/grid/snapping, drag-and-drop image upload, multiple document tabs, keyboard shortcuts, and project save/autosave.
- **Layers**: Create, delete, duplicate, rename, reorder, group/ungroup, lock/hide, opacity, blend modes (Normal, Multiply, Screen, Overlay, Soft Light, Hard Light, Color Dodge, Color Burn, Linear Dodge, Linear Burn, Darken, Lighten, Difference, Exclusion, Hue, Saturation, Color, Luminosity), layer thumbnails, merge/flatten, and non-destructive adjustment layers.
- **Selections**: Rectangular & Elliptical Marquee, Lasso, Polygonal Lasso, Magic Wand (tolerance, contiguous), Select All/Deselect/Invert, Add/Subtract/Intersect modes, Feathering, and marching-ants overlay.
- **Masking**: Layer masks (reveal all / hide all / from selection), paint on masks (black/white/gray brush with size, hardness, opacity, flow), mask inversion, mask overlay visualization (rubylith), mask density & feathering, and enable/disable mask.
- **Basic Adjustments**: Non-destructive per-layer & adjustment-layer pixel pipeline for Brightness, Contrast, Exposure, Highlights, Shadows, Saturation, Vibrance, Temperature, Tint, Hue, Gamma, and Levels (black/mid/white points), plus Before/After preview.
- **Undo / Redo**: Reliable command/snapshot history stack with History panel and `Ctrl+Z` / `Ctrl+Shift+Z` shortcuts.

## Quick Start (Local Development)

### Backend
```bash
cd backend
npm install
npm run dev
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

### Docker
```bash
docker compose up --build
```
