'use client';

import { useJobStatus } from '@/hooks/useJobStatus';
import ResultView from '@/components/ResultView';

interface JobStatusClientProps {
  jobId: string;
  initialStatus: string;
}

function ProcessingIndicator() {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <span
        aria-hidden="true"
        className="h-8 w-8 animate-spin rounded-full border-2 border-gray-300 border-t-gray-900"
      />
      <p className="text-sm font-medium text-gray-700">Analyzing your recording...</p>
      <p className="text-xs text-gray-400">This usually takes under a minute.</p>
    </div>
  );
}

/**
 * Client-side status view for a single job. Receives `initialStatus` from
 * the server component so the page can render its terminal state
 * immediately if the job was already done/failed at first server render,
 * rather than flashing a "loading" spinner while `useJobStatus` fires its
 * first poll.
 */
export default function JobStatusClient({ jobId, initialStatus }: JobStatusClientProps) {
  const { status, result, errorCode, error } = useJobStatus(jobId);

  // Prefer the hook's live status once it has one; fall back to the
  // server-provided initial value for the very first render.
  const effectiveStatus = status ?? initialStatus;

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-md border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700"
      >
        Something went wrong loading this job.
      </div>
    );
  }

  if (effectiveStatus === 'failed') {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-red-200 bg-red-50 px-4 py-6 text-center">
        <p className="text-sm font-semibold text-red-800">Analysis failed</p>
        {errorCode && <p className="text-xs text-red-600">{errorCode}</p>}
      </div>
    );
  }

  if (effectiveStatus === 'done' && result) {
    return <ResultView result={result} errorCode={errorCode} />;
  }

  // 'queued' | 'processing', or the hook hasn't resolved a status yet.
  return <ProcessingIndicator />;
}
