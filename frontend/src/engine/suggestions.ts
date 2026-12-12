/** Up to three edits worth offering for this photo. Nothing is applied until tapped. */
import { VisualContext } from './visualContext';

export function suggestEdits(context: VisualContext | null): string[] {
  if (!context) return [];
  const { lighting } = context;
  const out: string[] = [];
  if (lighting.subject_vs_background_diff_pct < -15) out.push('Brighten the subject');
  if (lighting.exposure.includes('underexposed')) out.push('Brighten the photo');
  if (lighting.highlight_clip_pct > 4) out.push('Reduce the highlights');
  if (lighting.temperature === 'cool') out.push('Make it a bit warmer');
  if (lighting.temperature === 'warm') out.push('Make it a bit cooler');
  if (lighting.contrast.includes('low contrast')) out.push('Add some contrast');
  if (context.regions.some((region) => region.type === 'sky')) out.push('Make the sky more dramatic');
  if (context.subjects.length > 0) out.push('Blur the background');
  return out.slice(0, 3);
}
