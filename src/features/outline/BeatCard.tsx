import type { MouseEvent } from "react";
import { Button } from "../../design-system/components";
import {
  SCENE_CONTINUITY_LABELS,
  type BeatRecord,
} from "../../services/ipc/types";

export interface OutlineEntityOption {
  id: string;
  entity_type: string;
  name: string;
}

export interface BeatCardProps {
  beat: BeatRecord;
  index: number;
  totalInChapter: number;
  selected: boolean;
  povName: string | null;
  locationName: string | null;
  busy: boolean;
  onSelect: (beat: BeatRecord) => void;
  onMoveUp: (beat: BeatRecord) => void;
  onMoveDown: (beat: BeatRecord) => void;
  onSplit: (beat: BeatRecord) => void;
  onMergeNext: (beat: BeatRecord) => void;
  onDelete: (beat: BeatRecord) => void;
  onOpenInWrite: (beat: BeatRecord) => void;
}

export function BeatCard({
  beat,
  index,
  totalInChapter,
  selected,
  povName,
  locationName,
  busy,
  onSelect,
  onMoveUp,
  onMoveDown,
  onSplit,
  onMergeNext,
  onDelete,
  onOpenInWrite,
}: BeatCardProps) {
  const stop = (e: MouseEvent, fn: () => void) => {
    e.stopPropagation();
    fn();
  };

  return (
    <article
      className={`dcs-beat-card ${selected ? "is-selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`场景 ${index + 1}：${beat.title || "未命名场景"}`}
      onClick={() => onSelect(beat)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(beat);
        }
      }}
    >
      <div className="dcs-beat-card__top">
        <div className="dcs-beat-card__heading">
          <span className="dcs-beat-card__index">{index + 1}.</span>
          <span className="dcs-beat-card__title">
            {beat.title || "未命名场景"}
          </span>
        </div>
        <div className="dcs-beat-card__actions">
          <button
            type="button"
            className="dcs-beat-card__icon-btn"
            title="上移场景"
            aria-label="上移场景"
            disabled={busy || index === 0}
            onClick={(e) => stop(e, () => onMoveUp(beat))}
          >
            ↑
          </button>
          <button
            type="button"
            className="dcs-beat-card__icon-btn"
            title="下移场景"
            aria-label="下移场景"
            disabled={busy || index >= totalInChapter - 1}
            onClick={(e) => stop(e, () => onMoveDown(beat))}
          >
            ↓
          </button>
        </div>
      </div>

      <div
        className={`dcs-beat-card__intent ${beat.intent.trim() ? "" : "dcs-beat-card__intent--empty"}`}
      >
        {beat.intent.trim() || "点击补充本场景的大纲要点…"}
      </div>

      <div className="dcs-beat-card__tags">
        <span className="dcs-beat-pill">
          {SCENE_CONTINUITY_LABELS[beat.continuity_mode]}
        </span>
        {beat.is_flashback ? (
          <span className="dcs-beat-pill dcs-beat-pill--amber">
            <span className="dcs-dot dcs-dot--amber" />
            回忆 / 倒叙
          </span>
        ) : null}
        {povName ? <span className="dcs-beat-pill">视角：{povName}</span> : null}
        {locationName ? (
          <span className="dcs-beat-pill">地点：{locationName}</span>
        ) : null}
      </div>

      <div className="dcs-beat-card__footer">
        <span className="dcs-beat-card__words">
          {beat.word_count > 0
            ? `${beat.word_count.toLocaleString()} 字`
            : "待写"}
        </span>
        <div className="dcs-beat-card__actions">
          <button
            type="button"
            className="dcs-beat-card__icon-btn"
            title="拆分场景"
            aria-label="拆分场景"
            disabled={busy}
            onClick={(e) => stop(e, () => onSplit(beat))}
          >
            拆分
          </button>
          <button
            type="button"
            className="dcs-beat-card__icon-btn"
            title="与下一场景合并"
            aria-label="与下一场景合并"
            disabled={busy || index >= totalInChapter - 1}
            onClick={(e) => stop(e, () => onMergeNext(beat))}
          >
            合并
          </button>
          <button
            type="button"
            className="dcs-beat-card__icon-btn dcs-beat-card__icon-btn--danger"
            title="删除场景"
            aria-label="删除场景"
            disabled={busy}
            onClick={(e) => stop(e, () => onDelete(beat))}
          >
            删除
          </button>
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => stop(e, () => onOpenInWrite(beat))}
          >
            进入写作 ›
          </Button>
        </div>
      </div>
    </article>
  );
}
