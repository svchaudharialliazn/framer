'use client';

import { useCallback, useState } from 'react';
import CopyButton from '@/components/CopyButton';

interface ShareButtonProps {
  jobId: string;
}

type ShareState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; shareUrl: string }
  | { status: 'error'; message: string };

/**
 * Generates (or fetches the existing) public share link for a completed job
 * via `POST /api/v1/jobs/[id]/share`, then displays it in a readonly text
 * input alongside a `CopyButton` for one-click copying.
 */
export default function ShareButton({ jobId }: ShareButtonProps) {
  const [state, setState] = useState<ShareState>({ status: 'idle' });

  const handleClick = useCallback(async () => {
    setState({ status: 'loading' });

    try {
      const res = await fetch(`/api/v1/jobs/${jobId}/share`, { method: 'POST' });

      if (!res.ok) {
        const body = await res.json().catch(() => null);
        const message =
          body?.error?.message ?? 'Something went wrong while creating the share link.';
        setState({ status: 'error', message });
        return;
      }

      const body = await res.json();
      setState({ status: 'success', shareUrl: body.shareUrl });
    } catch {
      setState({ status: 'error', message: 'Network error. Please try again.' });
    }
  }, [jobId]);

  if (state.status === 'success') {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            readOnly
            value={state.shareUrl}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full min-w-0 flex-1 rounded-md border border-gray-300 bg-gray-50 px-3 py-1.5 text-sm text-gray-800"
          />
          <CopyButton text={state.shareUrl} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={state.status === 'loading'}
        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition hover:border-gray-400 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {state.status === 'loading' ? 'Generating link…' : 'Share this result'}
      </button>
      {state.status === 'error' && (
        <p role="alert" className="text-sm text-red-600">
          {state.message}
        </p>
      )}
    </div>
  );
}
