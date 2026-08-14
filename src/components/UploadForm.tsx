'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
  };
}

/** Formats a byte count as a human-readable MB string for display only. */
function formatSizeMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Drag-and-drop + click-to-browse upload form for the server-proxy upload
 * flow (POST /api/v1/upload). The file size/type checks here are a client-
 * side UX hint ONLY — the server re-validates everything (mime type, size,
 * duration) authoritatively in `validateVideoFile`, so nothing here needs to
 * be exhaustive or trusted.
 */
type InputMode = 'file' | 'url';

export default function UploadForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<InputMode>('file');
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleFileSelected = useCallback((selected: File | null) => {
    setErrorMessage(null);
    setFile(selected);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDragging(false);
      const dropped = e.dataTransfer.files?.[0] ?? null;
      handleFileSelected(dropped);
    },
    [handleFileSelected]
  );

  const handleSubmit = useCallback(async () => {
    const canSubmit = mode === 'file' ? Boolean(file) : videoUrl.trim().length > 0;
    if (!canSubmit || isUploading) {
      return;
    }

    setIsUploading(true);
    setErrorMessage(null);

    try {
      let response: Response;

      if (mode === 'file' && file) {
        const formData = new FormData();
        formData.append('video', file);
        response = await fetch('/api/v1/upload', { method: 'POST', body: formData });
      } else {
        response = await fetch('/api/v1/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoUrl: videoUrl.trim() }),
        });
      }

      if (response.status === 201) {
        const { jobId } = (await response.json()) as { jobId: string };
        router.push(`/jobs/${jobId}`);
        return;
      }

      const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
      setErrorMessage(body?.error?.message ?? 'Upload failed. Please try again.');
    } catch {
      setErrorMessage('Upload failed. Please check your connection and try again.');
    } finally {
      setIsUploading(false);
    }
  }, [mode, file, videoUrl, isUploading, router]);

  const canSubmit = mode === 'file' ? Boolean(file) : videoUrl.trim().length > 0;

  return (
    <div className="flex flex-col gap-4">
      {errorMessage && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <div className="flex gap-2 text-sm">
        <button
          type="button"
          onClick={() => setMode('file')}
          className={`rounded-md px-3 py-1.5 font-medium transition ${
            mode === 'file' ? 'bg-black text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
          }`}
        >
          Upload file
        </button>
        <button
          type="button"
          onClick={() => setMode('url')}
          className={`rounded-md px-3 py-1.5 font-medium transition ${
            mode === 'url' ? 'bg-black text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
          }`}
        >
          Paste a video URL
        </button>
      </div>

      {mode === 'file' ? (
        <div
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          role="button"
          tabIndex={0}
          aria-label="Drag and drop area to upload video, or press Enter to browse files"
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-12 text-center transition ${
            isDragging
              ? 'border-gray-900 bg-gray-50'
              : 'border-gray-300 bg-white hover:border-gray-400'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept="video/*"
            className="hidden"
            aria-label="Upload video file"
            onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
          />
          <p className="text-sm font-medium text-gray-700">
            Drop your screen recording here or click to browse
          </p>
          <p className="text-xs text-gray-400">MP4, WebM, or MOV</p>

          {file && (
            <p className="mt-2 rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700">
              {file.name} &middot; {formatSizeMb(file.size)}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor="video-url" className="text-sm font-medium text-gray-700">
            Video URL
          </label>
          <input
            id="video-url"
            type="url"
            placeholder="https://example.com/recording.mp4 or a YouTube link"
            value={videoUrl}
            onChange={(e) => setVideoUrl(e.target.value)}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-gray-500 focus:outline-none focus:ring-1 focus:ring-gray-500"
          />
          <p className="text-xs text-gray-400">
            Direct video file links (MP4/WebM/MOV) or hosted-video links (e.g. YouTube).
          </p>
        </div>
      )}

      <button
        type="button"
        onClick={handleSubmit}
        disabled={!canSubmit || isUploading}
        aria-busy={isUploading}
        className="flex items-center justify-center gap-2 rounded-md bg-black px-4 py-2 text-sm font-medium text-white transition hover:bg-gray-800 disabled:cursor-not-allowed disabled:bg-gray-300"
      >
        {isUploading && (
          <span
            aria-hidden="true"
            className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
          />
        )}
        {isUploading ? 'Uploading...' : 'Upload & Analyze'}
      </button>
    </div>
  );
}
