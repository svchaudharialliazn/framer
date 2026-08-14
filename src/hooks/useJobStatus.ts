'use client';

import { useEffect, useRef, useState } from 'react';

import type { VisionResult } from '@/lib/validation';

interface JobStatusState {
  status: string | null;
  result: VisionResult | null;
  errorCode: string | null;
  error: string | null;
  loading: boolean;
}

interface JobResponseBody {
  id: string;
  status: string;
  result: VisionResult | null;
  errorCode: string | null;
  estimatedCostUsd: number;
  actualCostUsd: number | null;
  createdAt: string;
  completedAt: string | null;
}

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

const TERMINAL_STATUSES = new Set(['done', 'failed']);

const INITIAL_POLL_INTERVAL_MS = 1000;
const MAX_POLL_INTERVAL_MS = 5000;

/**
 * Computes the delay before the next poll, given how many polls have
 * already happened without reaching a terminal status. Grows
 * monotonically from `INITIAL_POLL_INTERVAL_MS` up to
 * `MAX_POLL_INTERVAL_MS` — the exact curve doesn't matter, only that it's
 * a gentle exponential-ish backoff so we don't hammer the endpoint for a
 * job that takes a while.
 */
function nextPollDelayMs(pollCount: number): number {
  return Math.min(MAX_POLL_INTERVAL_MS, INITIAL_POLL_INTERVAL_MS * Math.pow(1.3, pollCount));
}

/**
 * Polls `GET /api/v1/jobs/:id` on an interval with exponential backoff
 * until the job reaches a terminal status (`done`/`failed`) or the fetch
 * itself fails/returns a non-2xx status (also treated as terminal — there's
 * no point continuing to poll a job we can no longer reach or aren't
 * authorized to see).
 */
export function useJobStatus(jobId: string): JobStatusState {
  const [status, setStatus] = useState<string | null>(null);
  const [result, setResult] = useState<VisionResult | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollCountRef = useRef(0);
  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = false;
    pollCountRef.current = 0;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const poll = async () => {
      try {
        const response = await fetch(`/api/v1/jobs/${jobId}`);

        if (cancelledRef.current) {
          return;
        }

        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
          setError(body?.error?.message ?? 'Something went wrong loading this job.');
          setLoading(false);
          return;
        }

        const body = (await response.json()) as JobResponseBody;

        if (cancelledRef.current) {
          return;
        }

        setStatus(body.status);
        setResult(body.result);
        setErrorCode(body.errorCode);
        setLoading(false);

        if (TERMINAL_STATUSES.has(body.status)) {
          return;
        }

        pollCountRef.current += 1;
        const delay = nextPollDelayMs(pollCountRef.current);
        timerRef.current = setTimeout(poll, delay);
      } catch {
        if (cancelledRef.current) {
          return;
        }
        setError('Something went wrong loading this job.');
        setLoading(false);
      }
    };

    void poll();

    return () => {
      cancelledRef.current = true;
      clearTimer();
    };
  }, [jobId]);

  return { status, result, errorCode, error, loading };
}
