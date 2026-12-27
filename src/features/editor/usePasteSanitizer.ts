import { useCallback } from "react";
import { canonicalize } from "../../editor/imeQueue";
import { useToastStore } from "../../stores/useToastStore";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";

export interface PasteSanitizeResult {
  cleaned: string;
  changed: boolean;
  original: string;
}

export function sanitizePastedText(raw: string): PasteSanitizeResult {
  const cleaned = canonicalize(raw);
  return {
    cleaned,
    changed: cleaned !== raw,
    original: raw,
  };
}

/**
 * Cleans hidden characters (\u200B, \uFEFF), CRLF/CR, trailing whitespace,
 * and non-NFC Unicode sequences on paste, offering a one-click restore toast.
 */
export function usePasteSanitizer() {
  const pasteAutoClean = useWorkspaceStore((s) => s.pasteAutoClean);
  const pushToast = useToastStore((s) => s.pushToast);

  const processPaste = useCallback(
    (raw: string, onRestoreOriginal: (original: string) => void): string => {
      if (!pasteAutoClean) return raw;
      const res = sanitizePastedText(raw);
      if (res.changed) {
        pushToast("已自动清理隐藏字符与多余空格", {
          durationMs: 4200,
          actionLabel: "还原原文",
          onAction: () => onRestoreOriginal(res.original),
        });
      }
      return res.cleaned;
    },
    [pasteAutoClean, pushToast]
  );

  return { processPaste };
}
