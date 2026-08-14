'use client';

import { useCallback, useRef, useState } from 'react';

const COPIED_LABEL_DURATION_MS = 1500;

interface CopyButtonProps {
  text: string;
}

/** Small clipboard icon, inline so this component has no icon-library dependency. */
function ClipboardIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="currentColor"
      className="h-4 w-4"
    >
      <path d="M7 3a1 1 0 0 0-1 1v1H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-1V4a1 1 0 0 0-1-1H7zm1 2V5h4v0h-4zM5 7h10v9H5V7z" />
    </svg>
  );
}

/**
 * Copies `text` to the clipboard on click and shows a brief "Copied!"
 * confirmation before reverting to the normal label.
 */
export default function CopyButton({ text }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleClick = useCallback(() => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
        }
        timerRef.current = setTimeout(() => setCopied(false), COPIED_LABEL_DURATION_MS);
      })
      .catch(() => {
        // Clipboard access can fail (permissions, insecure context, etc).
        // There's nothing actionable to show the user beyond the button
        // simply not confirming — deliberately no error state here.
      });
  }, [text]);

  return (
    <button
      type="button"
      onClick={handleClick}
      className="flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:border-gray-400 hover:bg-gray-50"
    >
      <ClipboardIcon />
      {copied ? 'Copied!' : 'Copy'}
    </button>
  );
}
