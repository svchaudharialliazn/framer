import type { VisionResult } from '@/lib/validation';
import CopyButton from '@/components/CopyButton';

interface ResultViewProps {
  result: VisionResult;
  errorCode?: string | null;
}

// Marker inserted by `applyAttribution` (see the upload/worker layer) before
// `build_prompt` is persisted: '\n\n---\nMade with Reframe (https://reframe.app)'.
// Detecting this exact substring lets us split the DISPLAY of build_prompt
// into "main content" + "attribution footer" without ever touching the
// underlying string that gets copied (DA6) — CopyButton always receives the
// full, unmodified `result.build_prompt`.
const ATTRIBUTION_MARKER = 'Made with Reframe';

function splitBuildPrompt(buildPrompt: string): { main: string; attribution: string | null } {
  const markerIndex = buildPrompt.indexOf(ATTRIBUTION_MARKER);
  if (markerIndex === -1) {
    return { main: buildPrompt, attribution: null };
  }

  // Attribution is appended as '\n\n---\nMade with Reframe (...)'. Walk
  // back from the marker to also drop the '---' separator line it's
  // attached to, so the "main" pane doesn't end in a dangling divider.
  const beforeMarker = buildPrompt.slice(0, markerIndex);
  const separatorIndex = beforeMarker.lastIndexOf('---');
  const mainEnd = separatorIndex !== -1 ? separatorIndex : markerIndex;

  return {
    main: buildPrompt.slice(0, mainEnd).trimEnd(),
    attribution: buildPrompt.slice(markerIndex).trim(),
  };
}

function Badge({ label, qualifier }: { label: string; qualifier: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs">
      <span className="font-medium text-gray-800">{label}</span>
      <span className="text-gray-400">({qualifier})</span>
    </span>
  );
}

/**
 * Renders a completed `VisionResult`. Two deliberate presentation choices
 * carried over from prior design review:
 *
 * - `detected_stack` / `visual_effects` are shown as badges with a visually
 *   muted "(PROBABLE)" qualifier next to each name, reinforcing that these
 *   are inferences from a screen recording, never stated as fact.
 * - `build_prompt`'s trailing attribution line (DA6) is split out into its
 *   own small, clearly-labeled footer so it doesn't blend invisibly into
 *   the rest of the prompt text — but `CopyButton` still receives the full
 *   original string, so copying matches exactly what's persisted.
 */
export default function ResultView({ result, errorCode }: ResultViewProps) {
  const { main: buildPromptMain, attribution } = splitBuildPrompt(result.build_prompt);

  return (
    <div className="flex flex-col gap-8">
      {errorCode === 'DEGRADED_LLM_RESPONSE' && (
        <div
          role="alert"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          This analysis is incomplete or lower-confidence than usual — the AI model had trouble
          processing this recording. You can try uploading again.
        </div>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
          Summary
        </h2>
        <p className="text-sm leading-relaxed text-gray-800">{result.summary}</p>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
          Detailed walkthrough
        </h2>
        <pre className="whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800">
          {result.detailed_description}
        </pre>
      </section>

      {result.detected_stack.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Detected stack
          </h2>
          <div className="flex flex-wrap gap-2">
            {result.detected_stack.map((item, index) => (
              <Badge key={`${item.name}-${index}`} label={item.name} qualifier="PROBABLE" />
            ))}
          </div>
        </section>
      )}

      {result.visual_effects.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
            Visual effects
          </h2>
          <div className="flex flex-wrap gap-2">
            {result.visual_effects.map((item, index) => (
              <Badge key={`${item.name}-${index}`} label={item.name} qualifier="PROBABLE" />
            ))}
          </div>
        </section>
      )}

      <p className="text-sm italic text-gray-500">{result.confidence_note}</p>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
          Study notes
        </h2>
        {/*
          Raw markdown rendered as preformatted text is an intentional MVP
          treatment for this phase — a real markdown renderer (e.g.
          react-markdown) could replace this `<pre>` block later without
          changing the data contract.
        */}
        <pre className="whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800">
          {result.study_notes}
        </pre>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">
            Build prompt
          </h2>
          <CopyButton text={result.build_prompt} />
        </div>
        <pre className="whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800">
          {buildPromptMain}
        </pre>
        {attribution && (
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1 text-xs text-gray-500">
            <span aria-hidden="true">🏷️</span>
            <span>Free tier · Made with Reframe</span>
          </div>
        )}
      </section>
    </div>
  );
}
