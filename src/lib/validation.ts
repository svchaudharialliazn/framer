import { z } from 'zod';

/**
 * Shape of the structured output produced by the vision/LLM pipeline for a
 * completed Job (persisted into `Job.result`).
 *
 * `confidence` / `probability` are constrained to the literal 'PROBABLE'
 * rather than a free-form string or number. This is deliberate: the
 * product framing is that we never claim certainty about detected
 * tech/effects from a screen recording alone, and encoding that as a Zod
 * literal makes it a structural impossibility for the LLM-facing parser to
 * accept anything that reads as "certain".
 */
export const VisionResultSchema = z
  .object({
    summary: z.string(),
    // Thorough, timestamp-referencing, chronological walkthrough of what
    // happens on screen (scrolling, clicks, transitions, layout changes) —
    // more granular and blow-by-blow than `study_notes`, which stays a
    // higher-level structural summary.
    detailed_description: z.string(),
    detected_stack: z
      .array(
        z
          .object({
            name: z.string(),
            confidence: z.literal('PROBABLE'),
          })
          .strict()
      )
      .default([]),
    visual_effects: z
      .array(
        z
          .object({
            name: z.string(),
            probability: z.literal('PROBABLE'),
          })
          .strict()
      )
      .default([]),
    confidence_note: z.string(),
    study_notes: z.string(),
    build_prompt: z.string(),
  })
  .strict();

export type VisionResult = z.infer<typeof VisionResultSchema>;

/**
 * Metadata that accompanies an upload request. The raw file bytes are
 * handled outside of Zod (multipart/stream handling); this validates the
 * declared mime type and size that travel alongside them.
 */
export const UploadRequestMetadataSchema = z
  .object({
    mimeType: z.string(),
    sizeBytes: z.number().int().positive(),
  })
  .strict();

export type UploadRequestMetadata = z.infer<typeof UploadRequestMetadataSchema>;

/**
 * Body of a JSON (as opposed to multipart/form-data) upload request: a
 * video URL instead of a raw file. Handled by `resolveVideoBuffer` in
 * `src/lib/video-source.ts`, which normalizes this into the same
 * `{ buffer, mimeType }` shape the multipart path already produces before
 * anything else in the upload pipeline runs.
 */
export const UploadUrlRequestSchema = z
  .object({
    videoUrl: z.string().url(),
  })
  .strict();

export type UploadUrlRequest = z.infer<typeof UploadUrlRequestSchema>;

/** Body of a "create a share link for this job" request. */
export const ShareRequestSchema = z
  .object({
    jobId: z.string(),
  })
  .strict();

export type ShareRequest = z.infer<typeof ShareRequestSchema>;
