import { applyAttribution } from '@/lib/attribution';
import type { VisionResult } from '@/lib/validation';

function makeVisionResult(): VisionResult {
  return {
    summary: 'A summary of the recording.',
    detailed_description: 'At 0s, the hero section is visible. At 1s, the user scrolls down.',
    detected_stack: [{ name: 'React', confidence: 'PROBABLE' }],
    visual_effects: [{ name: 'Parallax scroll', probability: 'PROBABLE' }],
    confidence_note: 'These are best-effort guesses, not certainties.',
    study_notes: 'Some study notes.',
    build_prompt: 'Build a landing page with a hero section.',
  };
}

describe('applyAttribution', () => {
  it('appends the attribution marker to build_prompt on the free tier', () => {
    const input = makeVisionResult();
    const result = applyAttribution(input, 'free');

    expect(result.build_prompt).toContain('Made with Reframe');
  });

  it('does not mutate the input object on the free tier', () => {
    const input = makeVisionResult();
    const originalBuildPrompt = input.build_prompt;

    applyAttribution(input, 'free');

    expect(input.build_prompt).toBe(originalBuildPrompt);
  });

  it('returns build_prompt completely unchanged on the pro tier', () => {
    const input = makeVisionResult();
    const result = applyAttribution(input, 'pro');

    expect(result).toEqual(input);
    expect(result.build_prompt).toBe(input.build_prompt);
  });
});
