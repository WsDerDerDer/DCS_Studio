export type ToastTone = "default" | "success" | "warning" | "error";

export interface ToastItem {
  id: string;
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
}

const TONE_DOT_CLASS: Record<Exclude<ToastTone, "default">, string> = {
  success: "dcs-dot--green",
  warning: "dcs-dot--amber",
  error: "dcs-dot--red",
};

export function ToastStack({
  toasts,
  onDismiss,
  onPause,
  onResume,
}: {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
  onPause?: (id: string) => void;
  onResume?: (id: string) => void;
}) {
  if (toasts.length === 0) return null;

  return (
    <div className="dcs-toast-stack" aria-live="polite">
      {toasts.map((toast) => {
        const tone = toast.tone ?? "default";
        const dotClass = tone !== "default" ? TONE_DOT_CLASS[tone] : null;
        return (
          <div
            key={toast.id}
            className="dcs-toast"
            role="status"
            onMouseEnter={() => onPause?.(toast.id)}
            onMouseLeave={() => onResume?.(toast.id)}
          >
            {dotClass ? (
              <span className={`dcs-dot ${dotClass}`} aria-hidden="true" />
            ) : null}
            <span className="dcs-toast__message">{toast.message}</span>
            {toast.actionLabel && toast.onAction ? (
              <button
                type="button"
                className="dcs-toast__action"
                onClick={() => {
                  toast.onAction?.();
                  onDismiss(toast.id);
                }}
              >
                {toast.actionLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="dcs-toast__close"
              aria-label="关闭提示"
              onClick={() => onDismiss(toast.id)}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
