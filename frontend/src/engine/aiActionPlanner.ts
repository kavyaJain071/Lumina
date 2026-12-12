import {
  alignLayerInDoc,
  createTextLayerInDoc,
  cropDocumentInDoc,
  EDITOR_CAPABILITY_REGISTRY,
  EditorActionName,
  flipDocumentInDoc,
  resetLayerTransformInDoc,
  resizeDocumentInDoc,
  resolveLayerTarget,
  rotateDocumentInDoc,
  setLayerBlendModeInDoc,
  transformLayerInDoc,
  updateTextLayerInDoc,
} from './editorActions';
import { generateLayerThumbnail } from './compositor';
import { BlendMode, DocumentTab, Layer } from './types';

export interface AiEditorCommand {
  action: EditorActionName;
  target?: string;
  parameters: Record<string, unknown>;
  description: string;
}

export interface AiEditorActionPlan {
  commands: AiEditorCommand[];
  remainingAdjustmentClauses: string[];
  summary: string;
}

const LAYER_NOUN = /\b(layer|text|logo|canvas)\b/;

function extractQuotedText(text: string): string | null {
  const m = text.match(/['"]([^'"]{1,120})['"]/);
  return m ? m[1] : null;
}

function parseColorWord(text: string): string | undefined {
  if (/\bwhite\b/.test(text)) return '#ffffff';
  if (/\bblack\b/.test(text)) return '#000000';
  if (/\bred\b/.test(text)) return '#ef4444';
  if (/\bblue\b/.test(text)) return '#3b82f6';
  if (/\bgreen\b/.test(text)) return '#22c55e';
  if (/\byellow\b/.test(text)) return '#facc15';
  if (/\borange\b/.test(text)) return '#f97316';
  if (/\bgold\b/.test(text)) return '#fbbf24';
  const hex = text.match(/#[0-9a-f]{6}\b/i);
  return hex ? hex[0] : undefined;
}

function detectTargetHint(clause: string): string | undefined {
  const t = clause.toLowerCase();
  if (/\bbackground\b/.test(t)) return 'background';
  if (/\btext\b/.test(t)) return 'text';
  if (/\blogo\b/.test(t)) return 'logo';
  if (/\btop layer\b/.test(t)) return 'top';
  return undefined;
}

/**
 * Parses natural-language commands into validated, structured EditorActionCommands
 * backed by EDITOR_CAPABILITY_REGISTRY, leaving pure lighting/color clauses for
 * the parametric adjustment planner.
 */
export function planAiEditorActions(rawCommand: string, doc: Pick<DocumentTab, 'width' | 'height'>): AiEditorActionPlan {
  const trimmed = rawCommand.trim();
  const clauses = trimmed
    .split(/(?:,|;|\band\b|\bthen\b)+/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 1);

  const commands: AiEditorCommand[] = [];
  const remainingAdjustmentClauses: string[] = [];
  let lastCreatedTarget: 'text' | 'active' = 'active';

  for (const clause of clauses) {
    const t = clause.toLowerCase();
    const targetHint = detectTargetHint(t) ?? (/\b(it|this|that)\b/.test(t) ? lastCreatedTarget : 'active');

    // 1. Add / Create Text Layer
    if (/\b(add|create|insert|put)\b/.test(t) && /\btext\b/.test(t)) {
      const content = extractQuotedText(clause) || 'Lumina';
      const color = parseColorWord(t) || '#ffffff';
      const bold = /\bbold\b/.test(t);
      const italic = /\bitalic\b/.test(t);
      const sizeMatch = t.match(/\b(\d{2,3})\s*(?:px|pt)?\b/);
      const fontSize = sizeMatch ? Math.max(12, Math.min(200, Number(sizeMatch[1]))) : /\bsmall\b/.test(t) ? 26 : /\blarge\b/.test(t) ? 64 : 44;

      let y = Math.round(doc.height * 0.45);
      let x = Math.round(doc.width * 0.5 - 120);
      let align: 'left' | 'center' | 'right' = 'center';
      if (/\b(top)\b/.test(t)) y = Math.round(doc.height * 0.08);
      else if (/\b(bottom)\b/.test(t)) y = Math.round(doc.height * 0.82);
      if (/\b(left)\b/.test(t)) {
        x = Math.round(doc.width * 0.06);
        align = 'left';
      } else if (/\b(right)\b/.test(t)) {
        x = Math.round(doc.width * 0.62);
        align = 'right';
      }

      commands.push({
        action: 'create_text_layer',
        parameters: {
          content,
          color,
          fontWeight: bold ? 'bold' : 'normal',
          fontStyle: italic ? 'italic' : 'normal',
          fontSize,
          align,
          x,
          y,
        },
        description: `Add text layer "${content}"`,
      });
      lastCreatedTarget = 'text';
      continue;
    }

    // 2. Update Text Layer ("make the text larger", "change text color to gold")
    if ((/\btext\b/.test(t) || lastCreatedTarget === 'text') && /\b(larger|bigger|smaller|font|color|bold|italic)\b/.test(t)) {
      const patch: Record<string, unknown> = {};
      if (/\b(larger|bigger)\b/.test(t)) patch.deltaFontSize = 12;
      if (/\bsmaller\b/.test(t)) patch.deltaFontSize = -10;
      const col = parseColorWord(t);
      if (col) patch.color = col;
      if (/\bbold\b/.test(t)) patch.fontWeight = 'bold';
      if (/\bitalic\b/.test(t)) patch.fontStyle = 'italic';
      if (Object.keys(patch).length > 0) {
        commands.push({
          action: 'update_text_layer',
          target: 'text',
          parameters: patch,
          description: `Update text styling`,
        });
        continue;
      }
    }

    // 3. Crop Document ("crop the image to a square", "crop to 16:9")
    if (/\bcrop\b/.test(t)) {
      let ratio: number | null = null;
      if (/\bsquare|1:1\b/.test(t)) ratio = 1;
      else if (/\b16:9\b/.test(t)) ratio = 16 / 9;
      else if (/\b4:3\b/.test(t)) ratio = 4 / 3;
      else if (/\b3:2\b/.test(t)) ratio = 3 / 2;
      if (ratio) {
        const w = Math.min(doc.width, Math.round(doc.height * ratio));
        const h = Math.min(doc.height, Math.round(w / ratio));
        commands.push({
          action: 'crop_document',
          parameters: {
            x: Math.round((doc.width - w) / 2),
            y: Math.round((doc.height - h) / 2),
            width: w,
            height: h,
          },
          description: `Crop document to ${w}x${h}`,
        });
        continue;
      }
    }

    // 4. Layer Visibility ("hide the background layer", "show the logo")
    if (/\b(hide|show)\b/.test(t) && /\b(layer|background|logo|text)\b/.test(t)) {
      const visible = /\bshow\b/.test(t);
      commands.push({
        action: 'set_layer_visibility',
        target: targetHint,
        parameters: { visible },
        description: `${visible ? 'Show' : 'Hide'} ${targetHint} layer`,
      });
      continue;
    }

    // 5. Duplicate / Delete Layer
    if (/\bduplicate\b/.test(t) && /\blayer|logo|text|image\b/.test(t)) {
      commands.push({
        action: 'duplicate_layer',
        target: targetHint,
        parameters: {},
        description: `Duplicate ${targetHint} layer`,
      });
      continue;
    }
    if (/\bdelete\b/.test(t) && /\blayer\b/.test(t)) {
      commands.push({
        action: 'delete_layer',
        target: targetHint,
        parameters: {},
        description: `Delete ${targetHint} layer`,
      });
      continue;
    }

    // 6. Layer Opacity ("reduce opacity of logo to 70%", "opacity 50%")
    const opacityMatch = t.match(/\bopacity\b[^0-9]*(\d{1,3})\s*%?/);
    if (opacityMatch) {
      const opacity = Math.max(0, Math.min(100, Number(opacityMatch[1])));
      commands.push({
        action: 'set_layer_opacity',
        target: targetHint,
        parameters: { opacity },
        description: `Set ${targetHint} layer opacity to ${opacity}%`,
      });
      continue;
    }

    // 7. Rotate Layer or Document ("rotate it 10 degrees clockwise", "rotate document 90 degrees")
    const rotMatch = t.match(/\b(-?\d{1,3})\s*(?:deg|degree|degrees)\b/);
    if (/\brotate\b/.test(t)) {
      const deg = rotMatch ? Number(rotMatch[1]) : 90;
      const ccw = /\b(counterclockwise|counter-clockwise|ccw|left)\b/.test(t);
      const signedDeg = ccw ? -Math.abs(deg) : deg;
      if (/\bdocument|canvas\b/.test(t) && (Math.abs(signedDeg) === 90 || Math.abs(signedDeg) === 180)) {
        commands.push({
          action: 'rotate_document',
          parameters: { angle: signedDeg === 180 || signedDeg === -180 ? 180 : signedDeg > 0 ? 90 : -90 },
          description: `Rotate document ${signedDeg}°`,
        });
      } else {
        commands.push({
          action: 'rotate_layer',
          target: targetHint,
          parameters: { deltaRotation: signedDeg },
          description: `Rotate ${targetHint} layer ${signedDeg}°`,
        });
      }
      continue;
    }

    // 8. Flip Layer / Document
    if (/\bflip\b/.test(t)) {
      const axis = /\bvertical|vertically\b/.test(t) ? 'v' : 'h';
      commands.push({
        action: /\bdocument|canvas\b/.test(t) ? 'flip_document' : 'flip_layer',
        target: targetHint,
        parameters: { axis },
        description: `Flip ${axis === 'h' ? 'horizontally' : 'vertically'}`,
      });
      continue;
    }

    // 9. Align / Center Layer ("center the logo", "align to bottom-right")
    // "Center" alone usually names a place in the photo; it moves a layer only as a command.
    const alignRequest =
      /\balign\b/.test(t) ||
      /^(?:please\s+)?(?:cent(?:er|re)|(?:move|put|place|snap)\b.*\b(?:cent(?:er|re)|corner))\b/.test(t) ||
      (LAYER_NOUN.test(t) && /\b(?:cent(?:er|re)d|corner)\b/.test(t));
    if (alignRequest && !/\bbackground\b/.test(t)) {
      let horizontal: 'left' | 'center' | 'right' | undefined;
      let vertical: 'top' | 'center' | 'bottom' | undefined;
      if (/\bcent(?:er|re)/.test(t)) {
        if (/\bhorizontal|horizontally\b/.test(t)) horizontal = 'center';
        else if (/\bvertical|vertically\b/.test(t)) vertical = 'center';
        else {
          horizontal = 'center';
          vertical = 'center';
        }
      }
      if (/\bleft\b/.test(t)) horizontal = 'left';
      if (/\bright\b/.test(t)) horizontal = 'right';
      if (/\btop\b/.test(t)) vertical = 'top';
      if (/\bbottom\b/.test(t)) vertical = 'bottom';

      if (horizontal || vertical) {
        commands.push({
          action: 'align_layer',
          target: targetHint,
          parameters: { horizontal, vertical },
          description: `Align ${targetHint} layer`,
        });
        continue;
      }
    }

    // 10. Resize / Scale / Move Layer ("make it smaller", "half its current size", "move to the right", "higher")
    const transformText = t.replace(/\b(?:left|right|top|bottom|upper|lower)\s+half\b/g, '');
    if (
      (LAYER_NOUN.test(t) || /\b(move|resize|scale|shrink|enlarge)\b/.test(t) || /^(?:please\s+)?make\s+(?:it|this)\s+(?:smaller|larger|bigger|half|double)/.test(t)) &&
      /\b(smaller|larger|bigger|half|double|scale|resize|move|higher|lower)\b/.test(transformText) &&
      !/\b(brighter|darker|warmer|cooler|sky|sunlight|exposure|contrast|saturation|vibrance|warm|cool)\b/.test(t)
    ) {
      const params: Record<string, unknown> = { maintainAspectRatio: true };
      const pctMatch = t.match(/\b(\d{1,3})\s*%\b/);
      if (pctMatch) {
        params.scale = Math.max(0.1, Math.min(4, Number(pctMatch[1]) / 100));
      } else if (/\bhalf\b/.test(transformText)) {
        params.scale = 0.5;
      } else if (/\bdouble\b/.test(t)) {
        params.scale = 2.0;
      } else if (/\bsmaller\b/.test(t)) {
        params.scale = 0.7;
      } else if (/\b(larger|bigger)\b/.test(t)) {
        params.scale = 1.3;
      }

      const step = Math.round(Math.max(24, Math.min(120, doc.width * 0.12)));
      if (/\b(move|higher|lower)\b/.test(transformText)) {
        if (/\bright\b/.test(t)) params.dx = step;
        if (/\bleft\b/.test(t)) params.dx = -step;
        if (/\b(up|higher)\b/.test(t)) params.dy = -step;
        if (/\b(down|lower)\b/.test(t)) params.dy = step;
      }

      if (params.scale !== undefined || params.dx !== undefined || params.dy !== undefined) {
        commands.push({
          action: 'transform_layer',
          target: targetHint,
          parameters: params,
          description: `Transform ${targetHint} layer`,
        });
        continue;
      }
    }

    remainingAdjustmentClauses.push(clause);
  }

  return {
    commands,
    remainingAdjustmentClauses,
    summary: commands.map((c) => c.description).join('; '),
  };
}

/**
 * Validates and executes a list of structured AiEditorCommands against `doc`
 * using the exact same editorActions helpers used by the UI.
 */
export function executeAiEditorCommands(
  doc: DocumentTab,
  commands: AiEditorCommand[]
): { doc: DocumentTab; executedDescriptions: string[]; errors: string[] } {
  let current = doc;
  const executedDescriptions: string[] = [];
  const errors: string[] = [];

  for (const cmd of commands) {
    if (!EDITOR_CAPABILITY_REGISTRY[cmd.action]) {
      errors.push(`Unsupported editor action: ${cmd.action}`);
      continue;
    }

    const targetLayer: Layer | undefined = resolveLayerTarget(current, cmd.target);

    switch (cmd.action) {
      case 'create_text_layer': {
        const res = createTextLayerInDoc(current, cmd.parameters as Parameters<typeof createTextLayerInDoc>[1]);
        current = res.doc;
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'update_text_layer': {
        if (!targetLayer || targetLayer.type !== 'text' || !targetLayer.text) {
          errors.push('No text layer found to update.');
          break;
        }
        const p = cmd.parameters as Record<string, unknown>;
        const deltaSize = typeof p.deltaFontSize === 'number' ? p.deltaFontSize : 0;
        const nextFontSize = Math.max(8, Math.min(240, targetLayer.text.fontSize + deltaSize));
        current = updateTextLayerInDoc(current, targetLayer.id, {
          ...(typeof p.content === 'string' ? { content: p.content } : {}),
          ...(typeof p.color === 'string' ? { color: p.color } : {}),
          ...(p.fontWeight === 'bold' || p.fontWeight === 'normal' ? { fontWeight: p.fontWeight } : {}),
          ...(p.fontStyle === 'italic' || p.fontStyle === 'normal' ? { fontStyle: p.fontStyle } : {}),
          ...(deltaSize !== 0 ? { fontSize: nextFontSize } : {}),
        });
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'transform_layer':
      case 'rotate_layer': {
        if (!targetLayer) {
          errors.push('No target layer available for transform.');
          break;
        }
        current = transformLayerInDoc(current, targetLayer.id, cmd.parameters as Parameters<typeof transformLayerInDoc>[2]);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'align_layer': {
        if (!targetLayer) {
          errors.push('No target layer available for alignment.');
          break;
        }
        current = alignLayerInDoc(current, targetLayer.id, cmd.parameters as Parameters<typeof alignLayerInDoc>[2]);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'reset_layer_transform': {
        if (!targetLayer) break;
        current = resetLayerTransformInDoc(current, targetLayer.id);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'set_layer_visibility': {
        if (!targetLayer) break;
        const visible = Boolean(cmd.parameters.visible);
        current = {
          ...current,
          layers: current.layers.map((l) => (l.id === targetLayer.id ? { ...l, visible } : l)),
        };
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'set_layer_opacity': {
        if (!targetLayer) break;
        const opacity = Math.max(0, Math.min(100, Number(cmd.parameters.opacity ?? 100)));
        current = {
          ...current,
          layers: current.layers.map((l) => (l.id === targetLayer.id ? { ...l, opacity } : l)),
        };
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'set_layer_blend_mode': {
        if (!targetLayer) break;
        current = setLayerBlendModeInDoc(current, targetLayer.id, cmd.parameters.blendMode as BlendMode);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'duplicate_layer': {
        if (!targetLayer) break;
        const idx = current.layers.findIndex((l) => l.id === targetLayer.id);
        let copyCanvas: HTMLCanvasElement | undefined;
        if (targetLayer.canvas) {
          copyCanvas = document.createElement('canvas');
          copyCanvas.width = targetLayer.canvas.width;
          copyCanvas.height = targetLayer.canvas.height;
          copyCanvas.getContext('2d')!.drawImage(targetLayer.canvas, 0, 0);
        }
        const dup: Layer = {
          ...targetLayer,
          id: crypto.randomUUID(),
          name: `${targetLayer.name} Copy`,
          canvas: copyCanvas,
          text: targetLayer.text ? { ...targetLayer.text } : undefined,
          adjustments: { ...targetLayer.adjustments },
        };
        dup.thumbnailUrl = generateLayerThumbnail(dup);
        const nextLayers = [...current.layers];
        nextLayers.splice(Math.max(0, idx), 0, dup);
        current = { ...current, layers: nextLayers, activeLayerId: dup.id };
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'delete_layer': {
        if (!targetLayer || current.layers.length <= 1) {
          errors.push('Cannot delete the only remaining layer.');
          break;
        }
        const nextLayers = current.layers.filter((l) => l.id !== targetLayer.id);
        current = {
          ...current,
          layers: nextLayers,
          activeLayerId: nextLayers[0]?.id ?? '',
        };
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'crop_document': {
        current = cropDocumentInDoc(current, cmd.parameters as Parameters<typeof cropDocumentInDoc>[1]);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'resize_document': {
        const w = Number(cmd.parameters.width ?? current.width);
        const h = Number(cmd.parameters.height ?? current.height);
        current = resizeDocumentInDoc(current, w, h);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'rotate_document': {
        const angle = (cmd.parameters.angle as 90 | -90 | 180) || 90;
        current = rotateDocumentInDoc(current, angle);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'flip_document': {
        const axis = cmd.parameters.axis === 'v' ? 'v' : 'h';
        current = flipDocumentInDoc(current, axis);
        executedDescriptions.push(cmd.description);
        break;
      }
      case 'flip_layer': {
        if (!targetLayer) break;
        const axis = cmd.parameters.axis === 'v' ? 'v' : 'h';
        current = transformLayerInDoc(current, targetLayer.id, {
          flipX: axis === 'h' ? !targetLayer.flipX : targetLayer.flipX,
          flipY: axis === 'v' ? !targetLayer.flipY : targetLayer.flipY,
        });
        executedDescriptions.push(cmd.description);
        break;
      }
      default:
        errors.push(`Action ${cmd.action} requires file/UI context.`);
    }
  }

  return { doc: current, executedDescriptions, errors };
}
