import { useEffect, type ReactNode } from "react";
import { Button } from "./Button";

export interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  maxWidth?: number;
  footer?: ReactNode;
  children: ReactNode;
}

export function Modal({
  open,
  title,
  onClose,
  maxWidth = 520,
  footer,
  children,
}: ModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="dcs-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="dcs-modal" style={{ maxWidth }}>
        <div className="dcs-modal__header">
          <h2 className="dcs-modal__title">{title}</h2>
          <Button
            variant="ghost"
            iconOnly
            aria-label="关闭弹窗"
            onClick={onClose}
          >
            ✕
          </Button>
        </div>
        <div className="dcs-modal__body">{children}</div>
        {footer ? <div className="dcs-modal__footer">{footer}</div> : null}
      </div>
    </div>
  );
}
