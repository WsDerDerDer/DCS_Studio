import { useEffect, useMemo, useState } from "react";
import { Button, Modal } from "../../design-system/components";
import {
  computeDiffStats,
  computeTextDiff,
} from "../ai-assistant/textDiff";
import "./revisions.css";

import type {
  BeatRevisionRecord,
  BeatRevisionSourceKind,
} from "../../services/ipc/types";

export type { BeatRevisionRecord, BeatRevisionSourceKind };

export interface RevisionHistoryModalProps {
  open: boolean;
  beatId: string | null;
  beatLabel?: string;
  currentContent: string;
  revisions: BeatRevisionRecord[];
  loading: boolean;
  onClose: () => void;
  onCreateManualSnapshot: (note: string) => Promise<void>;
  onRestoreRevision: (revisionId: string) => Promise<void>;
}

function getSourceLabel(sourceKind: string): string {
  switch (sourceKind) {
    case "BEFORE_AI":
      return "AI 修改前快照";
    case "MANUAL":
      return "手动保存快照";
    case "AUTO_SNAPSHOT":
      return "恢复前自动备份";
    default:
      return "历史快照";
  }
}

function formatRevisionTime(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

export function RevisionHistoryModal({
  open,
  beatId,
  beatLabel,
  currentContent,
  revisions,
  loading,
  onClose,
  onCreateManualSnapshot,
  onRestoreRevision,
}: RevisionHistoryModalProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState("");
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmRestoreId(null);
      setErrorMessage(null);
      return;
    }
    if (revisions.length === 0) {
      setSelectedId(null);
      return;
    }
    setSelectedId((prev) =>
      prev && revisions.some((r) => r.id === prev) ? prev : revisions[0].id
    );
  }, [open, revisions]);

  const selectedRevision = useMemo(
    () => revisions.find((r) => r.id === selectedId) ?? null,
    [revisions, selectedId]
  );

  // 对比视角：以历史版本为基准 → 当前正文的变化（直观展示“若恢复将撤销哪些改动”）
  const diffSegments = useMemo(() => {
    if (!selectedRevision) return [];
    return computeTextDiff(selectedRevision.content, currentContent);
  }, [selectedRevision, currentContent]);

  const diffStats = useMemo(
    () => computeDiffStats(diffSegments),
    [diffSegments]
  );

  const handleSaveManual = async () => {
    if (!beatId || savingSnapshot) return;
    setSavingSnapshot(true);
    setErrorMessage(null);
    try {
      await onCreateManualSnapshot(noteInput.trim());
      setNoteInput("");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "保存快照失败，请稍后重试。"
      );
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!confirmRestoreId || restoring) return;
    setRestoring(true);
    setErrorMessage(null);
    try {
      await onRestoreRevision(confirmRestoreId);
      setConfirmRestoreId(null);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "恢复版本失败，当前正文未受影响。"
      );
    } finally {
      setRestoring(false);
    }
  };

  const modalTitle = beatLabel
    ? `历史版本 · ${beatLabel}`
    : "当前场景历史版本";

  return (
    <Modal
      open={open}
      title={modalTitle}
      onClose={onClose}
      maxWidth={880}
      footer={
        <div className="dcs-rev-footer">
          <span className="dcs-rev-footer__hint">
            每次恢复版本前，系统都会先自动备份当前正文。
          </span>
          <div className="dcs-rev-footer__actions">
            <Button variant="ghost" size="sm" onClick={onClose}>
              关闭
            </Button>
            {selectedRevision ? (
              <Button
                variant="primary"
                size="sm"
                disabled={restoring || loading}
                onClick={() => setConfirmRestoreId(selectedRevision.id)}
              >
                恢复到此版本
              </Button>
            ) : null}
          </div>
        </div>
      }
    >
      <div className="dcs-rev-toolbar">
        <input
          type="text"
          className="dcs-rev-toolbar__input"
          value={noteInput}
          disabled={!beatId || savingSnapshot}
          placeholder="可选备注，例如：调整雨夜对话前"
          aria-label="手动快照备注"
          onChange={(event) => setNoteInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void handleSaveManual();
            }
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          disabled={!beatId || savingSnapshot}
          onClick={() => void handleSaveManual()}
        >
          {savingSnapshot ? "正在保存…" : "保存当前手动快照"}
        </Button>
      </div>

      {errorMessage ? (
        <div className="dcs-rev-error" role="alert">
          <span className="dcs-rev-error__dot" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {confirmRestoreId ? (
        <div className="dcs-rev-confirm" role="alertdialog" aria-label="确认恢复版本">
          <div className="dcs-rev-confirm__text">
            确定要恢复到所选版本吗？系统会先自动备份当前版本，可随时切回。
          </div>
          <div className="dcs-rev-confirm__actions">
            <Button
              variant="ghost"
              size="sm"
              disabled={restoring}
              onClick={() => setConfirmRestoreId(null)}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={restoring}
              onClick={() => void handleConfirmRestore()}
            >
              {restoring ? "正在恢复…" : "确认恢复"}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="dcs-rev-layout">
        <aside className="dcs-rev-list" aria-label="历史快照列表">
          {loading ? (
            <div className="dcs-rev-empty">正在读取历史版本…</div>
          ) : revisions.length === 0 ? (
            <div className="dcs-rev-empty">
              暂无历史快照。点击上方按钮即可为当前正文留存备份。
            </div>
          ) : (
            revisions.map((rev) => {
              const active = rev.id === selectedId;
              return (
                <button
                  key={rev.id}
                  type="button"
                  className={[
                    "dcs-rev-item",
                    active ? "dcs-rev-item--active" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => {
                    setSelectedId(rev.id);
                    setConfirmRestoreId(null);
                  }}
                >
                  <div className="dcs-rev-item__top">
                    <span className="dcs-rev-item__source">
                      {getSourceLabel(rev.source_kind)}
                    </span>
                    <span className="dcs-rev-item__time">
                      {formatRevisionTime(rev.created_at)}
                    </span>
                  </div>
                  <div className="dcs-rev-item__meta">
                    <span>{rev.word_count.toLocaleString("zh-CN")} 字</span>
                    {rev.label ? (
                      <span className="dcs-rev-item__note">{rev.label}</span>
                    ) : null}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        <section className="dcs-rev-preview" aria-label="版本对比预览">
          {!selectedRevision ? (
            <div className="dcs-rev-empty">选择左侧任意快照以预览差异</div>
          ) : (
            <>
              <div className="dcs-rev-preview__header">
                <span className="dcs-rev-preview__title">
                  所选快照 → 当前正文差异
                </span>
                <span className="dcs-rev-preview__stats">
                  <span>当前新增 +{diffStats.addedChars}</span>
                  <span>当前删减 −{diffStats.removedChars}</span>
                </span>
              </div>
              <div className="dcs-rev-preview__body">
                {selectedRevision.content === currentContent ? (
                  <p className="dcs-rev-preview__same">
                    该快照内容与当前正文完全一致。
                  </p>
                ) : (
                  diffSegments.map((seg, index) => {
                    if (seg.kind === "delete") {
                      return (
                        <span key={`r-del-${index}`} className="dcs-rev-diff-del">
                          {seg.text}
                        </span>
                      );
                    }
                    if (seg.kind === "insert") {
                      return (
                        <span key={`r-ins-${index}`} className="dcs-rev-diff-ins">
                          {seg.text}
                        </span>
                      );
                    }
                    return (
                      <span key={`r-eq-${index}`} className="dcs-rev-diff-eq">
                        {seg.text}
                      </span>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
