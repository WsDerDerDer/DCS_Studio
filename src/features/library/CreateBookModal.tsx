import { useEffect, useState } from "react";
import { Button, Modal, Toggle } from "../../design-system/components";
import type {
  CoverTone,
  CreateProjectInput,
  ProjectRecord,
  ProjectStatus,
  UpdateProjectInput,
} from "../../services/ipc/types";

const GENRES = ["仙侠", "玄幻", "都市", "悬疑", "科幻", "历史", "言情", "散文"];
const COVER_OPTIONS: { value: CoverTone; label: string }[] = [
  { value: "paper", label: "暖纸" },
  { value: "chalk", label: "纸白" },
  { value: "stone", label: "浅灰" },
  { value: "ink", label: "墨黑" },
];

export interface CreateBookModalProps {
  open: boolean;
  editingProject?: ProjectRecord | null;
  onClose: () => void;
  onCreate: (input: CreateProjectInput) => Promise<void>;
  onUpdate: (input: UpdateProjectInput) => Promise<void>;
}

export function CreateBookModal({
  open,
  editingProject = null,
  onClose,
  onCreate,
  onUpdate,
}: CreateBookModalProps) {
  const [title, setTitle] = useState("");
  const [genre, setGenre] = useState("仙侠");
  const [summary, setSummary] = useState("");
  const [targetWords, setTargetWords] = useState(3000);
  const [coverTone, setCoverTone] = useState<CoverTone>("paper");
  const [status, setStatus] = useState<ProjectStatus>("ongoing");
  const [initFirstChapter, setInitFirstChapter] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (editingProject) {
      setTitle(editingProject.title);
      setGenre(editingProject.genre || "仙侠");
      setSummary(editingProject.summary || "");
      setTargetWords(editingProject.target_chapter_words || 3000);
      setCoverTone(editingProject.cover_tone || "paper");
      setStatus(editingProject.status);
    } else {
      setTitle("");
      setGenre("仙侠");
      setSummary("");
      setTargetWords(3000);
      setCoverTone("paper");
      setStatus("ongoing");
      setInitFirstChapter(true);
    }
  }, [open, editingProject]);

  const handleSubmit = async () => {
    if (!title.trim()) {
      setError("请输入书名");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (editingProject) {
        await onUpdate({
          id: editingProject.id,
          title: title.trim(),
          genre,
          summary,
          target_chapter_words: targetWords,
          cover_tone: coverTone,
          status,
        });
      } else {
        await onCreate({
          title: title.trim(),
          genre,
          summary,
          target_chapter_words: targetWords,
          cover_tone: coverTone,
          init_first_chapter: initFirstChapter,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editingProject ? "编辑书目信息" : "新建作品"}
      onClose={onClose}
      maxWidth={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? "处理中…"
              : editingProject
                ? "保存修改"
                : "创建并开始写作"}
          </Button>
        </>
      }
    >
      <div className="dcs-field">
        <label className="dcs-field__label" htmlFor="create-book-title">
          书名 *
        </label>
        <input
          id="create-book-title"
          className={`dcs-input${error ? " dcs-input--error" : ""}`}
          autoFocus
          placeholder="例如：寒渊剑纪"
          value={title}
          aria-invalid={Boolean(error)}
          onChange={(e) => {
            setTitle(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              void handleSubmit();
            }
          }}
        />
        {error ? <div className="dcs-field__error">{error}</div> : null}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div className="dcs-field">
          <label className="dcs-field__label">题材</label>
          <select
            className="dcs-select"
            value={genre}
            onChange={(e) => setGenre(e.target.value)}
          >
            {GENRES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>

        <div className="dcs-field">
          <label className="dcs-field__label">单章目标字数</label>
          <input
            className="dcs-input"
            type="number"
            min={500}
            step={500}
            value={targetWords}
            onChange={(e) => setTargetWords(Number(e.target.value) || 3000)}
          />
        </div>
      </div>

      <div className="dcs-field">
        <label className="dcs-field__label">一句话简介（选填）</label>
        <textarea
          className="dcs-textarea"
          placeholder="简单记录这本书的核心故事与气质"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </div>

      <div className="dcs-field">
        <label className="dcs-field__label">封面色调</label>
        <div style={{ display: "flex", gap: 8 }}>
          {COVER_OPTIONS.map((opt) => (
            <Button
              key={opt.value}
              size="sm"
              variant={coverTone === opt.value ? "primary" : "secondary"}
              onClick={() => setCoverTone(opt.value)}
            >
              {opt.label}
            </Button>
          ))}
        </div>
      </div>

      {editingProject ? (
        <div className="dcs-field">
          <label className="dcs-field__label">作品状态</label>
          <div style={{ display: "flex", gap: 8 }}>
            {(
              [
                ["ongoing", "连载中"],
                ["completed", "已完结"],
                ["archived", "归档"],
              ] as const
            ).map(([val, label]) => (
              <Button
                key={val}
                size="sm"
                variant={status === val ? "primary" : "secondary"}
                onClick={() => setStatus(val)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "8px 0 2px",
          }}
        >
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 500 }}>
              自动初始化「第一卷 · 第 1 章」
            </div>
            <div style={{ fontSize: 11.5, color: "var(--text-tertiary)" }}>
              创建后立即进入沉浸写作界面
            </div>
          </div>
          <Toggle
            checked={initFirstChapter}
            onChange={setInitFirstChapter}
            ariaLabel="自动初始化第一卷第一章"
          />
        </div>
      )}

    </Modal>
  );
}
