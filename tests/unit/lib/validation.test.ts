import { VisionResultSchema } from '@/lib/validation';

function validVisionResult() {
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

describe('VisionResultSchema', () => {
  it('accepts a fully valid object with PROBABLE confidence/probability everywhere', () => {
    const result = VisionResultSchema.safeParse(validVisionResult());

    expect(result.success).toBe(true);
  });

  it('rejects a detected_stack entry with confidence other than the literal PROBABLE', () => {
    const invalid = validVisionResult();
    invalid.detected_stack = [{ name: 'React', confidence: 'CERTAIN' } as never];

    const result = VisionResultSchema.safeParse(invalid);

    expect(result.success).toBe(false);
  });

  it('rejects an object missing the build_prompt key', () => {
    const invalid = validVisionResult() as Record<string, unknown>;
    delete invalid.build_prompt;

    const result = VisionResultSchema.safeParse(invalid);

    expect(result.success).toBe(false);
  });

  it('rejects an object missing the detailed_description key', () => {
    const invalid = validVisionResult() as Record<string, unknown>;
    delete invalid.detailed_description;

    const result = VisionResultSchema.safeParse(invalid);

    expect(result.success).toBe(false);
  });

  it('rejects an object with an extra/unexpected key (schema is .strict())', () => {
    const invalid = { ...validVisionResult(), unexpectedKey: 'surprise' };

    const result = VisionResultSchema.safeParse(invalid);

    expect(result.success).toBe(false);
  });
});
