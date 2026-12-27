import { useCallback, useEffect, useRef } from "react";
import { canonicalize, countNovelWords, sha256Hex } from "../../editor/imeQueue";
import {
  commitBeatContent,
  saveBeatDraft,
} from "../../services/ipc/workspace";
import { useWorkspaceStore } from "../../stores/useWorkspaceStore";

const DRAFT_DEBOUNCE_MS = 800;
const AUTO_SAVE_IDLE_MS = 3000;

interface DirtyEntry {
  beatId: string;
  content: string;
  baseHash: string;
}

export interface UseSilentAutosaveOptions {
  onBeatSaved?: (beatId: string, newHash: string, wordCount: number) => void;
  onSaveError?: (message: string) => void;
}

/**
 * Silent autosave engine:
 * - Saves crash-recovery draft after 800ms typing pause.
 * - Silently persists canonical content after 3s idle, chapter switch,
 *   window blur, or Ctrl+S / ⌘S.
 */
export function useSilentAutosave(options?: UseSilentAutosaveOptions) {
  const setSaveStatus = useWorkspaceStore((s) => s.setSaveStatus);
  const pendingRef = useRef<Map<string, DirtyEntry>>(new Map());
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isFlushingRef = useRef(false);
  const pendingFlushAgainRef = useRef(false);
  const onBeatSavedRef = useRef(options?.onBeatSaved);
  const onSaveErrorRef = useRef(options?.onSaveError);

  onBeatSavedRef.current = options?.onBeatSaved;
  onSaveErrorRef.current = options?.onSaveError;

  const clearTimers = useCallback(() => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flushDraftsOnly = useCallback(async () => {
    const entries = Array.from(pendingRef.current.values());
    if (entries.length === 0) return;
    for (const entry of entries) {
      try {
        await saveBeatDraft(entry.beatId, entry.content, entry.baseHash);
      } catch (err) {
        onSaveErrorRef.current?.(
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  }, []);

  const flushAll = useCallback(async () => {
    clearTimers();
    if (isFlushingRef.current) {
      pendingFlushAgainRef.current = true;
      return;
    }
    if (pendingRef.current.size === 0) {
      setSaveStatus("saved");
      return;
    }
    isFlushingRef.current = true;
    try {
      do {
        pendingFlushAgainRef.current = false;
        const entries = Array.from(pendingRef.current.values());
        if (entries.length === 0) break;
        setSaveStatus("saving");
        for (const entry of entries) {
          const canon = canonicalize(entry.content);
          const newHash = await commitBeatContent(
            entry.beatId,
            canon,
            entry.baseHash
          );
          const latest = pendingRef.current.get(entry.beatId);
          if (latest && latest.content === entry.content) {
            pendingRef.current.delete(entry.beatId);
          } else if (latest) {
            // Update baseHash so the follow-up flush commits against the new hash.
            latest.baseHash = newHash || latest.baseHash;
          }
          const fallbackHash = newHash || (await sha256Hex(canon));
          onBeatSavedRef.current?.(
            entry.beatId,
            fallbackHash,
            countNovelWords(canon)
          );
        }
      } while (pendingFlushAgainRef.current || pendingRef.current.size > 0);
      setSaveStatus("saved");
    } catch (err) {
      setSaveStatus("error");
      onSaveErrorRef.current?.(
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      isFlushingRef.current = false;
    }
  }, [clearTimers, setSaveStatus]);

  const retryFlush = useCallback(async () => {
    await flushAll();
  }, [flushAll]);

  const scheduleChange = useCallback(
    (beatId: string, content: string, baseHash: string) => {
      pendingRef.current.set(beatId, { beatId, content, baseHash });
      setSaveStatus("dirty");

      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
      draftTimerRef.current = setTimeout(() => {
        draftTimerRef.current = null;
        void flushDraftsOnly();
      }, DRAFT_DEBOUNCE_MS);

      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void flushAll();
      }, AUTO_SAVE_IDLE_MS);
    },
    [flushAll, flushDraftsOnly, setSaveStatus]
  );

  const hasPending = useCallback(() => pendingRef.current.size > 0, []);

  useEffect(() => {
    const onBlur = () => {
      if (pendingRef.current.size > 0) {
        void flushAll();
      }
    };
    const onBeforeUnload = () => {
      if (pendingRef.current.size > 0) {
        void flushAll();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushAll();
      }
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("keydown", onKeyDown);
      clearTimers();
      if (pendingRef.current.size > 0) {
        void flushAll();
      }
    };
  }, [clearTimers, flushAll]);

  return { scheduleChange, flushAll, retryFlush, hasPending };
}
