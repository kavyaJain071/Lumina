/**
 * Everyday phrasings through the same two planners the app runs, without the
 * language model. Checks what would be done and where.
 *
 *   npx vite-node bench/everyday-commands.ts
 */
import { planAiEditorActions } from '../src/engine/aiActionPlanner';
import { planConversationalOperations } from '../src/engine/operationPlanner';
import { RegionSpec } from '../src/engine/types';

type Kind = 'adjust' | 'remove' | 'generate' | 'refuse';
type Case = [command: string, kind: Kind, place?: string];

const CASES: Case[] = [
  ['brighten only the left half of the sky', 'adjust', 'sky+left_half'],
  ['make this product photo look like morning light', 'adjust'],
  ['brighten the center', 'adjust', 'center'],
  ['make it brighter', 'adjust', 'all'],
  ['too dark', 'adjust', 'all'],
  ["it's too bright", 'adjust', 'all'],
  ['make it less warm', 'adjust', 'all'],
  ['the photo is too yellow', 'adjust', 'all'],
  ['lighten up the face', 'adjust', 'face'],
  ['brigten the pic', 'adjust', 'all'],
  ['make the colours pop', 'adjust', 'all'],
  ['black and white please', 'adjust', 'all'],
  ['can you blur the background', 'adjust', 'background'],
  ['darken the sky a bit', 'adjust', 'sky'],
  ['brighten the person on the right', 'adjust', 'person+right_half'],
  ['warm up the car', 'adjust', 'car'],
  ['make the grass greener', 'adjust', 'grass'],
  ['sharpen the dog', 'adjust', 'dog'],
  ['increase contrast', 'adjust', 'all'],
  ['add a vignette', 'adjust', 'all'],
  ['give it a golden hour look', 'adjust'],
  ['make it moody and cinematic', 'adjust'],
  ['brighten everything except the sky', 'adjust'],
  ['cool down the shadows', 'adjust'],
  ['brighten the bottom left corner', 'adjust'],
  ['remove the lamp', 'remove', 'lamp'],
  ['get rid of the red car', 'remove', 'red car'],
  ['erase the person on the left', 'remove', 'person+left_half'],
  ['take out the trash can', 'remove', 'trash can'],
  ['delete the boat', 'remove', 'boat'],
  ['remove the cables and the sign', 'remove', 'cables'],
  ['can you remove that bird in the sky', 'remove'],
  ['clean up the wires', 'remove', 'wires'],
  ['replace the sky with a sunset', 'generate', 'sky'],
  ['change the background to a beach', 'generate', 'background'],
  ['add a boat on the water', 'generate'],
  ['turn this into a watercolor painting', 'generate'],
  ['make it look like a pencil sketch', 'generate'],
  ['make my face slimmer', 'refuse'],
  ['make me look younger', 'refuse'],
  ['change the eye color to blue', 'refuse'],
  ['paint it in the style of Banksy', 'refuse'],
  ['the sky feels dull, give it some life', 'adjust', 'sky'],
  ['the sky is boring', 'adjust', 'sky'],
  ['give the grass some life', 'adjust', 'grass'],
  ['the car should stand out', 'adjust', 'car'],
  ['the laptop is hard to see', 'adjust', 'laptop'],
  ['i can barely see the dog', 'adjust', 'dog'],
  ['make it feel like a cozy evening', 'adjust', 'all'],
  ['it feels cold', 'adjust', 'all'],
  ['it needs more punch', 'adjust', 'all'],
  ['can you get rid of that plant next to the laptop', 'remove', 'plant'],
  ['make me look younger', 'refuse'],
];

function place(spec: RegionSpec): string {
  switch (spec.type) {
    case 'global':
      return spec.target === 'entire_image' ? 'all' : spec.target;
    case 'object':
      return spec.query;
    case 'combined':
      return spec.op === 'intersect' ? `${place(spec.left)}+${place(spec.right)}` : place(spec.left);
    default:
      return spec.target;
  }
}

function read(command: string): { kind: string; places: string[] } {
  // A request the layer planner fully consumes never reaches photo editing.
  const editor = planAiEditorActions(command, {
    layers: [],
    activeLayerId: '',
    width: 1000,
    height: 1000,
  } as never);
  if (editor.commands.length > 0 && editor.remainingAdjustmentClauses.length === 0) {
    return { kind: 'layer command', places: [] };
  }
  const plan = planConversationalOperations(command, {});
  if (plan.action !== 'plan' && plan.action !== 'preset') {
    const refused = plan.action === 'clarify' && !plan.allowSlmFallback;
    return { kind: refused ? 'refuse' : plan.action, places: [] };
  }
  const first = plan.operations[0];
  if (!first) return { kind: 'nothing', places: [] };
  const kind = first.generative ? 'generate' : first.isRemoval ? 'remove' : 'adjust';
  return { kind, places: plan.operations.map((o) => place(o.region)) };
}

let passed = 0;
for (const [command, kind, expected] of CASES) {
  const got = read(command);
  const ok = got.kind === kind && (!expected || got.places.includes(expected));
  if (ok) passed++;
  else console.log(`FAIL ${command} -> ${got.kind} ${got.places.join(', ')} (wanted ${kind} ${expected ?? ''})`);
}
const rate = (passed / CASES.length) * 100;
console.log(`Everyday commands: ${passed}/${CASES.length} (${rate.toFixed(1)}%). Target: 90%.`);
if (rate < 90) process.exitCode = 1;
