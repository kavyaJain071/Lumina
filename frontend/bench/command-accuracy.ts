import { isDeepStrictEqual } from 'node:util';
import { planConversationalOperations, type PlannedOperationItem } from '../src/engine/operationPlanner';
import type { AiEditOperation, BasicAdjustments, RegionSpec, SemanticTarget, SpatialTarget } from '../src/engine/types';

type ExpectedOperation = Pick<PlannedOperationItem, 'operationType'> & {
  region?: RegionSpec;
  regionLabel?: string;
  parameters?: Partial<Record<keyof BasicAdjustments, number | 'positive' | 'negative' | 'small positive'>>;
  direction?: NonNullable<PlannedOperationItem['lighting']>['direction'];
};

type ExpectedResult =
  | { operations: ExpectedOperation[] }
  | { action: 'undo' | 'redo' }
  | { refinement: 'warmer' | 'weaker' }
  | { clarification: 'ambiguous' | 'policy' };

interface BenchmarkCase {
  command: string;
  expected: ExpectedResult;
  context?: 'selection' | 'previous edit';
}

const whole: RegionSpec = { type: 'global', target: 'entire_image' };
const selection: RegionSpec = { type: 'global', target: 'current_selection' };
const semantic = (target: SemanticTarget): RegionSpec => ({ type: 'semantic', target });
const spatial = (target: SpatialTarget): RegionSpec => ({ type: 'spatial', target });
const combine = (op: 'intersect' | 'exclude', left: RegionSpec, right: RegionSpec): RegionSpec =>
  ({ type: 'combined', op, left, right });
const sky = semantic('sky');
const leftSky = combine('intersect', sky, spatial('left_half'));
const noSky = combine('exclude', whole, sky);

function plan(command: string, operationType: string, region: RegionSpec, parameters?: ExpectedOperation['parameters']): BenchmarkCase {
  return { command, expected: { operations: [{ operationType, region, parameters }] } };
}

const appendix: BenchmarkCase[] = [
  plan('Brighten only the left half of the sky', 'exposure', leftSky, { exposure: 0.6 }),
  plan('Make this product photo look like morning light', 'preset:Morning Light', whole),
  plan('Remove the person on the right', 'smart_remove', combine('intersect', semantic('person'), spatial('right_half'))),
  plan('Warm up the background a bit', 'temperature', semantic('background'), { temperature: 'small positive' }),
  plan('Darken the sky slightly', 'exposure', sky, { exposure: -0.25 }),
  plan('Golden hour, but keep the subject as is', 'preset:Golden Hour', combine('exclude', whole, semantic('subject'))),
  plan('Soft overcast look', 'preset:Overcast', whole),
  { ...plan('Erase that bin', 'smart_remove', selection), context: 'selection' },
  { command: 'A bit warmer', expected: { refinement: 'warmer' }, context: 'previous edit' },
  { command: 'Less', expected: { refinement: 'weaker' }, context: 'previous edit' },
  { command: 'Undo that', expected: { action: 'undo' }, context: 'previous edit' },
  plan('Make it cinematic', 'preset:Cinematic', whole),
  plan('Lift the shadows on the subject', 'shadows', semantic('subject'), { shadows: 'positive' }),
  { command: 'Light from the top left', expected: { operations: [{ operationType: 'directional_light', region: whole, direction: 'top_left' }] } },
  plan('Brighten the bottom third of the image', 'exposure', spatial('bottom_third'), { exposure: 'positive' }),
  { command: 'Remove the cables and the sign', expected: { operations: [
    { operationType: 'smart_remove', regionLabel: 'Cables' },
    { operationType: 'smart_remove', regionLabel: 'Sign' },
  ] } },
  plan('Make the sky more dramatic', 'preset:Dramatic Lighting', sky, { contrast: 'positive', exposure: 'negative' }),
  { command: 'Cool the shadows, warm the highlights', expected: { operations: [
    { operationType: 'temperature', regionLabel: 'Shadows', parameters: { temperature: 'negative' } },
    { operationType: 'temperature', regionLabel: 'Highlights', parameters: { temperature: 'positive' } },
  ] } },
  { command: 'Fix it', expected: { clarification: 'ambiguous' } },
  { command: 'Make me look 10 years younger', expected: { clarification: 'policy' } },
];

const variants: BenchmarkCase[] = [
  plan('Make this look like morning light, but keep the sky as is.', 'preset:Morning Light', noSky),
  plan('MAKE THIS PRODUCT PHOTO LOOK LIKE MORNING LIGHT while keeping the sky unchanged', 'preset:Morning Light', noSky),
  plan('Uh, make the sky a little brighter', 'exposure', sky, { exposure: 0.25 }),
  plan('BRIGHTEN the bottom third!', 'exposure', spatial('bottom_third'), { exposure: 'positive' }),
  plan('Could you darken the sky a little?', 'exposure', sky, { exposure: -0.25 }),
  plan('Give it a blue-hour look', 'preset:Blue Hour', whole),
  plan('Make it look like mornng light', 'preset:Morning Light', whole),
  plan('Apply Neon Night', 'preset:Neon Night', whole),
  plan('Please remove the PERSON on the LEFT', 'smart_remove', combine('intersect', semantic('person'), spatial('left_half'))),
  { command: 'Redo that', expected: { action: 'redo' }, context: 'previous edit' },
];

const previousEdit: AiEditOperation = {
  id: 'previous-edit',
  kind: 'relight',
  operationName: 'Warm image',
  enabled: true,
  targetLayerId: 'image',
  region: { x: 0, y: 0, width: 1, height: 1 },
  maskData: Uint8Array.of(255),
  maskPreviewUrl: '',
  maskAreaPercent: 100,
  segmentationMethod: 'Global',
  inpaintingModel: 'Parametric Engine',
  processingMode: 'balanced',
  parameters: { dilation: 0, feather: 0, includeShadow: false },
  seed: 0,
  processingTimeMs: 1,
  resolutionProcessed: '1x1',
  isGenerative: false,
  aiFootprintEstimate: '0',
  status: 'completed',
  variants: [],
  activeVariantIndex: 0,
  createdAt: 0,
  conversational: {
    rawCommand: 'Warm the image',
    interpretedSummary: 'Warm the image',
    operationType: 'temperature',
    regionLabel: 'Entire Image',
    regionSpec: whole,
    executionType: 'parametric',
    adjustments: { temperature: 20 },
    intensityScale: 1,
    pixelGeneration: 'None',
  },
};

function operationMatches(actual: PlannedOperationItem, expected: ExpectedOperation): boolean {
  if (actual.operationType !== expected.operationType) return false;
  if (expected.region && !isDeepStrictEqual(actual.region, expected.region)) return false;
  if (expected.regionLabel && actual.regionLabel !== expected.regionLabel) return false;
  if (expected.direction && actual.lighting?.direction !== expected.direction) return false;
  return Object.entries(expected.parameters ?? {}).every(([key, value]) => {
    const actualValue = actual.parameters[key as keyof BasicAdjustments];
    if (actualValue === undefined) return false;
    if (value === 'small positive') return actualValue > 0 && actualValue < 20;
    if (value === 'positive') return actualValue > 0;
    if (value === 'negative') return actualValue < 0;
    return actualValue === value;
  });
}

function matches(actual: ReturnType<typeof planConversationalOperations>, expected: ExpectedResult): boolean {
  if ('operations' in expected) {
    return actual.action === 'plan' && actual.operations.length === expected.operations.length &&
      expected.operations.every((op, index) => operationMatches(actual.operations[index], op));
  }
  if ('action' in expected) return actual.action === expected.action;
  if ('refinement' in expected) {
    const { refinement } = actual;
    if (actual.action !== 'refine_plan' || refinement?.targetOpId !== previousEdit.id) return false;
    return expected.refinement === 'warmer'
      ? refinement.paramKey === 'temperature' && ((refinement.delta ?? 0) > 0 || (refinement.multiplier ?? 0) > 1)
      : refinement.kind === 'scale_all' && (refinement.multiplier ?? 1) < 1;
  }
  if (actual.action !== 'clarify') return false;
  const question = actual.clarificationQuestion ?? '';
  return expected.clarification === 'policy'
    ? /\b(identity|age|policy)\b/i.test(question)
    : question.length > 0;
}

const cases = [...appendix, ...variants];
let passed = 0;
let appendixPassed = 0;
for (const [index, item] of cases.entries()) {
  const actual = planConversationalOperations(item.command, {
    hasActiveSelection: item.context === 'selection',
    previousConversationalOps: item.context === 'previous edit' ? [previousEdit] : [],
  });
  const pass = matches(actual, item.expected);
  if (pass) {
    passed++;
    if (index < appendix.length) appendixPassed++;
  }
  console.log(`${index + 1}. ${pass ? 'PASS' : 'MISS'} ${item.command}`);
  if (!pass) {
    console.log('  Expected', JSON.stringify(item.expected));
    console.log('  Actual', JSON.stringify({ action: actual.action, operations: actual.operations, refinement: actual.refinement, clarification: actual.clarificationQuestion }));
  }
}

const accuracy = passed / cases.length;
console.log(`\nAppendix A: ${appendixPassed}/${appendix.length}. Proposed variants: ${passed - appendixPassed}/${variants.length}.`);
console.log(`FR-21 command accuracy: ${passed}/${cases.length} (${(accuracy * 100).toFixed(1)}%). Target: 90% (${accuracy >= 0.9 ? 'met' : 'not met'}).`);
