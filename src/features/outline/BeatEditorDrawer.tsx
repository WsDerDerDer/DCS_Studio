import { useEffect, useState } from "react";
import { Button, Toggle } from "../../design-system/components";
import {
  DEFAULT_SCENE_CONTINUITY,
  SCENE_CONTINUITY_LABELS,
  type BeatRecord,
  type SceneContinuity,
  type UpdateBeatMetaInput,
} from "../../services/ipc/types";
import type { OutlineEntityOption } from "./BeatCard";

export interface BeatEditorDrawerProps {
  beat: BeatRecord | null;
  chapterTitle: string;
  entities: OutlineEntityOption[];
  saving: boolean;
  onClose: () => void;
  onSave: (input: UpdateBeatMetaInput) => Promise<void>;
  onOpenInWrite: (beat: BeatRecord) => void;
}

const CONTINUITY_OPTIONS = Object.keys(
  SCENE_CONTINUITY_LABELS
) as SceneContinuity[];

function isCharacterType(t: string): boolean {
  const upper = t.toUpperCase();
  return upper === "CHARACTER" || upper === "PERSON" || t === "角色";
}

function isLocationType(t: string): boolean {
  const upper = t.toUpperCase();
  return upper === "LOCATION" || upper === "PLACE" || t === "地点";
}

export function BeatEditorDrawer({
  beat,
  chapterTitle,
  entities,
  saving,
  onClose,
  onSave,
  onOpenInWrite,
}: BeatEditorDrawerProps) {
  const [title, setTitle] = useState("");
  const [intent, setIntent] = useState("");
  const [continuityMode, setContinuityMode] =
    useState<SceneContinuity>(DEFAULT_SCENE_CONTINUITY);
  const [isFlashback, setIsFlashback] = useState(false);
  const [povEntityId, setPovEntityId] = useState<string>("");
  const [locationEntityId, setLocationEntityId] = useState<string>("");

  useEffect(() => {
    if (!beat) return;
    setTitle(beat.title);
    setIntent(beat.intent);
    setContinuityMode(beat.continuity_mode);
    setIsFlashback(beat.is_flashback);
    setPovEntityId(beat.pov_entity_id ?? "");
    setLocationEntityId(beat.location_entity_id ?? "");
  }, [beat]);

  useEffect(() => {
    if (!beat) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [beat, onClose]);

  if (!beat) return null;

  const characters = entities.filter((e) => isCharacterType(e.entity_type));
  const locations = entities.filter((e) => isLocationType(e.entity_type));
  const povOptions = characters.length > 0 ? characters : entities;
  const locationOptions = locations.length > 0 ? locations : entities;

  const handleSave = async () => {
    await onSave({
      beat_id: beat.id,
      title: title.trim() || "未命名场景",
      intent,
      continuity_mode: continuityMode,
      is_flashback: isFlashback,
      pov_entity_id: povEntityId || null,
      location_entity_id: locationEntityId || null,
    });
  };

  return (
    <div
      className="dcs-outline-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="编辑场景详情"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dcs-outline-drawer">
        <div className="dcs-outline-drawer__header">
          <div style={{ minWidth: 0 }}>
            <h2 className="dcs-outline-drawer__title">编辑场景大纲</h2>
            <div className="dcs-outline-drawer__hint">{chapterTitle}</div>
          </div>
          <Button
            variant="ghost"
            iconOnly
            aria-label="关闭编辑面板"
            onClick={onClose}
          >
            ✕
          </Button>
        </div>

        <div className="dcs-outline-drawer__body">
          <div className="dcs-field">
            <label className="dcs-field__label" htmlFor="outline-beat-title">
              场景标题
            </label>
            <input
              id="outline-beat-title"
              className="dcs-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：林渊苏醒"
            />
          </div>

          <div className="dcs-field">
            <label className="dcs-field__label" htmlFor="outline-beat-intent">
              大纲要点
            </label>
            <textarea
              id="outline-beat-intent"
              className="dcs-textarea"
              rows={5}
              value={intent}
              onChange={(e) => setIntent(e.target.value)}
              placeholder="写下本场发生的核心冲突、转折或要埋下的线索…"
            />
          </div>

          <div className="dcs-field">
            <label
              className="dcs-field__label"
              htmlFor="outline-beat-continuity"
            >
              承接方式
            </label>
            <select
              id="outline-beat-continuity"
              className="dcs-select"
              value={continuityMode}
              onChange={(e) =>
                setContinuityMode(e.target.value as SceneContinuity)
              }
            >
              {CONTINUITY_OPTIONS.map((mode) => (
                <option key={mode} value={mode}>
                  {SCENE_CONTINUITY_LABELS[mode]}
                </option>
              ))}
            </select>
            <div className="dcs-outline-drawer__hint">
              用于标记本场与上一场的时间和空间衔接关系。
            </div>
          </div>

          <div className="dcs-outline-drawer__toggle-row">
            <div>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 500,
                  color: "var(--text-primary)",
                }}
              >
                回忆 / 倒叙场景
              </div>
              <div className="dcs-outline-drawer__hint">
                开启后在大纲板与时间线中单独标注。
              </div>
            </div>
            <Toggle
              checked={isFlashback}
              onChange={setIsFlashback}
              ariaLabel="切换回忆或倒叙标记"
            />
          </div>

          <div className="dcs-field">
            <label className="dcs-field__label" htmlFor="outline-beat-pov">
              视角人物
            </label>
            <select
              id="outline-beat-pov"
              className="dcs-select"
              value={povEntityId}
              onChange={(e) => setPovEntityId(e.target.value)}
            >
              <option value="">未指定视角人物</option>
              {povOptions.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name}
                </option>
              ))}
            </select>
          </div>

          <div className="dcs-field">
            <label className="dcs-field__label" htmlFor="outline-beat-location">
              场景地点
            </label>
            <select
              id="outline-beat-location"
              className="dcs-select"
              value={locationEntityId}
              onChange={(e) => setLocationEntityId(e.target.value)}
            >
              <option value="">未指定场景地点</option>
              {locationOptions.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name}
                </option>
              ))}
            </select>
            {entities.length === 0 ? (
              <div className="dcs-outline-drawer__hint">
                在「设定集」添加角色与地点后，即可在此关联。
              </div>
            ) : null}
          </div>

          <div
            style={{
              marginTop: 18,
              padding: "10px 12px",
              borderRadius: "var(--radius-sm)",
              background: "var(--bg-input)",
              fontSize: 12,
              color: "var(--text-secondary)",
            }}
          >
            当前正文字数：{beat.word_count.toLocaleString()} 字
          </div>
        </div>

        <div className="dcs-outline-drawer__footer">
          <Button variant="secondary" onClick={() => onOpenInWrite(beat)}>
            进入此场景写作 ›
          </Button>
          <div style={{ display: "flex", gap: 8 }}>
            <Button variant="ghost" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={handleSave} disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
