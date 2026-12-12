/** Changes an existing Edit Card: "warmer", "a bit less", "leave the face alone". */
import { PlannedPlanRefinement } from './operationPlanner';
import { combineRegionMasks } from './regionResolver';
import { createMaskPreviewDataUrl } from './smartRemove';
import { AiEditOperation, BasicAdjustments, ConversationalEditMetadata } from './types';

type Settings = Pick<ConversationalEditMetadata, 'adjustments' | 'effects' | 'lighting'>;

export function scaleIntensity(op: AiEditOperation, multiplier: number): AiEditOperation {
  if (!op.conversational) return op;
  const scale = Math.max(0.1, Math.min(2, Number((op.conversational.intensityScale * multiplier).toFixed(2))));
  return { ...op, conversational: { ...op.conversational, intensityScale: scale } };
}

export function refineOperation(
  op: AiEditOperation,
  ref: PlannedPlanRefinement,
  exclusion: Uint8Array | null,
  width: number,
  height: number
): AiEditOperation {
  const conv = op.conversational;
  if (!conv) return op;
  if (ref.kind === 'scale_all') {
    const scaled = scaleIntensity(op, ref.multiplier ?? 1);
    return {
      ...scaled,
      conversational: { ...scaled.conversational!, interpretedSummary: `${conv.interpretedSummary} (${ref.summary})` },
    };
  }

  const edit = <T extends Settings>(node: T, id: string | undefined): T => {
    if (ref.targetSubOperationId && id !== ref.targetSubOperationId) return node;
    const adjustments = { ...node.adjustments };
    const effects = node.effects ? { ...node.effects } : undefined;
    let lighting = node.lighting ? { ...node.lighting } : undefined;
    const key = ref.paramKey as keyof BasicAdjustments;
    if (ref.kind === 'remove_param' && ref.paramKey) {
      if (ref.paramKey === 'vignette' || ref.paramKey === 'blur' || ref.paramKey === 'sharpen') {
        delete effects?.[ref.paramKey];
      } else if (ref.paramKey === 'lighting') lighting = undefined;
      else delete adjustments[key];
    } else if (ref.kind === 'scale_param' && ref.multiplier && typeof adjustments[key] === 'number') {
      adjustments[key] = Number((adjustments[key]! * ref.multiplier).toFixed(2));
    } else if (ref.kind === 'update_sub_region_param' && ref.paramKey && ref.delta) {
      const value = Number(((adjustments[key] ?? 0) + ref.delta).toFixed(2));
      adjustments[key] = key === 'temperature' ? Math.max(-100, Math.min(100, value)) : value;
    }
    return { ...node, adjustments, effects, lighting };
  };

  const exclude = ref.kind === 'exclude_region' ? exclusion : null;
  const without = (mask: Uint8Array) => (exclude ? combineRegionMasks('exclude', mask, exclude) : mask);
  const excludedName = ref.excludeRegion?.type === 'semantic' ? ref.excludeRegion.target : '';

  const subOperations = conv.subOperations?.map((sub) => {
    if (exclude) {
      if (sub.regionLabel.toLowerCase() === excludedName) return { ...sub, enabled: false };
      const mask = without(sub.maskData);
      return { ...sub, maskData: mask, maskPreviewUrl: createMaskPreviewDataUrl(mask, width, height) };
    }
    if (
      ref.kind === 'update_sub_region_param' &&
      ref.targetRegionLabel &&
      !sub.regionLabel.toLowerCase().includes(ref.targetRegionLabel)
    ) {
      return sub;
    }
    return edit(sub, sub.id);
  });

  const maskData = without(op.maskData);
  return {
    ...op,
    maskData,
    maskPreviewUrl: maskData === op.maskData ? op.maskPreviewUrl : createMaskPreviewDataUrl(maskData, width, height),
    conversational: {
      ...edit(conv, conv.subOperations?.[0]?.id),
      subOperations,
      interpretedSummary: `${conv.interpretedSummary} (${ref.summary})`,
    },
  };
}
