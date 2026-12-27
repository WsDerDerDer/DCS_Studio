import { useEffect, useRef } from "react";
import {
  AI_QUICK_ACTION_LABELS,
  type AiQuickAction,
  type SelectionBubbleProps,
} from "./types";
import "./aiAssistant.css";

const QUICK_ACTIONS: AiQuickAction[] = [
  "polish",
  "expand",
  "condense",
  "rewrite_tone",
];

export function SelectionBubble({
  visible,
  position,
  selectedText,
  onAction,
  onCheckConsistency,
  onDismiss,
}: SelectionBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!visible) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onDismiss();
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const el = bubbleRef.current;
      if (el && !el.contains(event.target as Node)) {
        onDismiss();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [visible, onDismiss]);

  if (!visible || !selectedText.trim()) {
    return null;
  }

  const clampedLeft = Math.max(16, position.left);
  const clampedTop = Math.max(12, position.top);

  return (
    <div
      ref={bubbleRef}
      className="dcs-selection-bubble"
      role="toolbar"
      aria-label="选区快捷创作操作"
      style={{ top: `${clampedTop}px`, left: `${clampedLeft}px` }}
      onMouseDown={(event) => {
        // 避免点击气泡按钮时编辑器失去选区焦点
        event.preventDefault();
      }}
    >
      {QUICK_ACTIONS.map((action) => (
        <button
          key={action}
          type="button"
          className="dcs-selection-bubble__btn"
          onClick={() => onAction(action, selectedText)}
        >
          {AI_QUICK_ACTION_LABELS[action]}
        </button>
      ))}
      <span className="dcs-selection-bubble__divider" aria-hidden="true" />
      <button
        type="button"
        className="dcs-selection-bubble__btn dcs-selection-bubble__btn--accent"
        onClick={() => onCheckConsistency(selectedText)}
      >
        查连贯
      </button>
    </div>
  );
}
