import { create } from "zustand";
import type { ToastItem, ToastTone } from "../design-system/components";

const MAX_TOASTS = 4;
const DEFAULT_DURATION_MS = 3600;

interface ToastTimerMeta {
  timer: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
}

interface ToastState {
  toasts: ToastItem[];
  pushToast: (
    message: string,
    options?: {
      durationMs?: number;
      tone?: ToastTone;
      actionLabel?: string;
      onAction?: () => void;
    }
  ) => string;
  dismissToast: (id: string) => void;
  pauseToast: (id: string) => void;
  resumeToast: (id: string) => void;
}

const timerMap = new Map<string, ToastTimerMeta>();

function clearToastTimer(id: string): void {
  const meta = timerMap.get(id);
  if (meta?.timer) {
    clearTimeout(meta.timer);
  }
  timerMap.delete(id);
}

export const useToastStore = create<ToastState>((set, get) => ({
  toasts: [],
  pushToast(message, options) {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const item: ToastItem = {
      id,
      message,
      tone: options?.tone ?? "default",
      actionLabel: options?.actionLabel,
      onAction: options?.onAction,
    };

    const current = get().toasts;
    const overflowCount = current.length + 1 - MAX_TOASTS;
    if (overflowCount > 0) {
      const evicted = current.slice(0, overflowCount);
      for (const old of evicted) {
        clearToastTimer(old.id);
      }
    }

    set((s) => ({ toasts: [...s.toasts.slice(-(MAX_TOASTS - 1)), item] }));

    const duration = options?.durationMs ?? DEFAULT_DURATION_MS;
    if (duration > 0) {
      const timer = setTimeout(() => {
        get().dismissToast(id);
      }, duration);
      timerMap.set(id, {
        timer,
        remainingMs: duration,
        startedAt: Date.now(),
      });
    }
    return id;
  },
  dismissToast(id) {
    clearToastTimer(id);
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  pauseToast(id) {
    const meta = timerMap.get(id);
    if (!meta || !meta.timer) return;
    clearTimeout(meta.timer);
    const elapsed = Date.now() - meta.startedAt;
    timerMap.set(id, {
      timer: null,
      remainingMs: Math.max(0, meta.remainingMs - elapsed),
      startedAt: meta.startedAt,
    });
  },
  resumeToast(id) {
    const meta = timerMap.get(id);
    if (!meta || meta.timer) return;
    if (!get().toasts.some((t) => t.id === id)) {
      timerMap.delete(id);
      return;
    }
    const remaining = Math.max(250, meta.remainingMs);
    const timer = setTimeout(() => {
      get().dismissToast(id);
    }, remaining);
    timerMap.set(id, {
      timer,
      remainingMs: remaining,
      startedAt: Date.now(),
    });
  },
}));
