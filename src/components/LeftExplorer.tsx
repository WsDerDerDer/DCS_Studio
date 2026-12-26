import {
  getChapterBubbleBadge,
  getForeshadowingLight,
  settlementBadgeText,
  type AliasMatchMode,
  type ChapterItem,
  type EntityItem,
  type ForeshadowingItem,
  type LeftTab,
  type VolumeItem,
} from "../store/workspaceStore";

export interface LeftExplorerProps {
  activeTab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  volumes: VolumeItem[];
  chapters: ChapterItem[];
  activeChapterId: string;
  currentChapterNum: number;
  onSelectChapter: (chapterId: string) => void;
  entities: EntityItem[];
  permanentIgnoredAliases: string[];
  onUpdateAliasMode: (
    entityId: string,
    aliasIndex: number,
    matchMode: AliasMatchMode
  ) => void;
  foreshadowings: ForeshadowingItem[];
  onToggleForeshadowResolved: (id: string) => void;
  onOpenColdStart: () => void;
}

const MATCH_MODES: AliasMatchMode[] = ["EXACT_ONLY", "CONTEXT_REQUIRED", "DISABLED"];

export function LeftExplorer({
  activeTab,
  onTabChange,
  volumes,
  chapters,
  activeChapterId,
  currentChapterNum,
  onSelectChapter,
  entities,
  permanentIgnoredAliases,
  onUpdateAliasMode,
  foreshadowings,
  onToggleForeshadowResolved,
  onOpenColdStart,
}: LeftExplorerProps) {
  return (
    <aside
      style={{
        width: 248,
        borderRight: "1px solid #262a33",
        background: "#13161c",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        flexShrink: 0,
      }}
    >
      {/* 3 Fixed Tabs */}
      <div
        style={{
          display: "flex",
          borderBottom: "1px solid #262a33",
          fontSize: 12,
        }}
      >
        {(
          [
            { id: "outline", label: "大纲树" },
            { id: "lore", label: "设定集" },
            { id: "foreshadow", label: "伏笔账本" },
          ] as Array<{ id: LeftTab; label: string }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              style={{
                flex: 1,
                padding: "8px 0",
                border: "none",
                borderBottom: active ? "2px solid #60a5fa" : "2px solid transparent",
                background: active ? "#1a1f29" : "transparent",
                color: active ? "#f3f4f6" : "#9ca3af",
                cursor: "pointer",
                fontWeight: active ? 600 : 400,
                fontSize: 12,
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: 10,
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        {activeTab === "outline" && (
          <>
            {volumes.map((vol) => {
              const volChapters = chapters.filter((c) => c.volume_id === vol.id);
              return (
                <div key={vol.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div
                    style={{
                      fontSize: 11,
                      color: "#94a3b8",
                      fontWeight: 600,
                      letterSpacing: 0.3,
                    }}
                  >
                    {vol.title}
                  </div>
                  {volChapters.map((ch) => {
                    const isSelected = ch.id === activeChapterId;
                    const bubble = getChapterBubbleBadge(ch.summary);
                    const bubbleColor =
                      bubble.priority === "CONFLICT_COPY"
                        ? "#f87171"
                        : bubble.priority === "BLOCKED_BY_PIN"
                          ? "#f59e0b"
                          : bubble.priority === "TRUNCATED_PENDING"
                            ? "#60a5fa"
                            : "#fbbf24";

                    return (
                      <div
                        key={ch.id}
                        onClick={() => onSelectChapter(ch.id)}
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          cursor: "pointer",
                          background: isSelected ? "#1f2937" : "#181b22",
                          border: isSelected
                            ? "1px solid #4b5563"
                            : "1px solid #242832",
                          fontSize: 12,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 4,
                            marginBottom: 4,
                          }}
                        >
                          <span style={{ fontWeight: 600, color: "#e5e7eb" }}>
                            {ch.title}
                          </span>
                        </div>
                        <div style={{ color: "#9ca3af", fontSize: 11, lineHeight: 1.5 }}>
                          <div>
                            Beat {ch.summary.active_beat_count} · {ch.summary.total_word_count} 字 ·{" "}
                            <span style={{ color: "#cbd5e1" }}>
                              {settlementBadgeText(ch.summary)}
                            </span>
                          </div>
                          <div
                            style={{
                              display: "flex",
                              gap: 6,
                              flexWrap: "wrap",
                              marginTop: 2,
                              alignItems: "center",
                            }}
                          >
                            {bubble.label && (
                              <span
                                style={{
                                  color: bubbleColor,
                                  fontWeight: 600,
                                  fontSize: 10,
                                }}
                              >
                                ▲ {bubble.label}
                              </span>
                            )}
                            {ch.legacy_status === "LEGACY_UNEXTRACTED" && (
                              <span style={{ color: "#a78bfa", fontSize: 10 }}>
                                LEGACY_UNEXTRACTED
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </>
        )}

        {activeTab === "lore" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 11, color: "#94a3b8" }}>
              快照基准：截至第 {currentChapterNum} 章
            </div>
            {entities.map((ent) => (
              <div
                key={ent.id}
                style={{
                  padding: 8,
                  borderRadius: 6,
                  border: "1px solid #242832",
                  background: "#181b22",
                  fontSize: 12,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <span style={{ fontWeight: 600, color: "#e5e7eb" }}>
                    {ent.name}
                    {ent.is_pinned && (
                      <span style={{ color: "#fbbf24", marginLeft: 4, fontSize: 10 }}>
                        📌 Pin
                      </span>
                    )}
                  </span>
                  <span style={{ color: "#64748b", fontSize: 10 }}>{ent.kind}</span>
                </div>
                <div style={{ color: "#9ca3af", fontSize: 11, marginTop: 2 }}>
                  {ent.realm_or_tag}
                </div>
                {ent.aliases.length > 0 && (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 4,
                      marginTop: 6,
                    }}
                  >
                    {ent.aliases.map((al, idx) => (
                      <div
                        key={al.alias}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          fontSize: 11,
                        }}
                      >
                        <span style={{ color: "#cbd5e1" }}>别名：{al.alias}</span>
                        <select
                          value={al.match_mode}
                          onChange={(e) =>
                            onUpdateAliasMode(
                              ent.id,
                              idx,
                              e.target.value as AliasMatchMode
                            )
                          }
                          style={{
                            background: "#0f1115",
                            color: "#e2e8f0",
                            border: "1px solid #334155",
                            borderRadius: 4,
                            fontSize: 10,
                            padding: "1px 4px",
                          }}
                        >
                          {MATCH_MODES.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {permanentIgnoredAliases.length > 0 && (
              <div
                style={{
                  marginTop: 4,
                  padding: 8,
                  borderRadius: 6,
                  border: "1px dashed #334155",
                  fontSize: 11,
                  color: "#94a3b8",
                }}
              >
                永久忽略词典：{permanentIgnoredAliases.join("、")}
              </div>
            )}
          </div>
        )}

        {activeTab === "foreshadow" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 11, color: "#94a3b8" }}>
              当前章节：第 {currentChapterNum} 章（🟢正常 / 🟡临期≤5章 / 🔴超期）
            </div>
            {foreshadowings.map((fs) => {
              const light = getForeshadowingLight(fs, currentChapterNum);
              const dot =
                light === "RED" ? "🔴" : light === "YELLOW" ? "🟡" : "🟢";
              const remaining = fs.target_chapter - currentChapterNum;
              return (
                <div
                  key={fs.id}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    border:
                      light === "RED"
                        ? "1px solid #7f1d1d"
                        : light === "YELLOW"
                          ? "1px solid #78350f"
                          : "1px solid #242832",
                    background: "#181b22",
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: 6,
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "#e5e7eb" }}>
                      {dot} {fs.title}
                    </span>
                  </div>
                  <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 4 }}>
                    埋设 Ch.{fs.planted_chapter} → 目标 Ch.{fs.target_chapter}（
                    {fs.status === "RESOLVED"
                      ? "已回收"
                      : remaining < 0
                        ? `超期 ${Math.abs(remaining)} 章`
                        : `剩 ${remaining} 章`}
                    ）
                  </div>
                  <div style={{ fontSize: 10, color: "#64748b", marginTop: 2 }}>
                    {fs.note}
                  </div>
                  <button
                    type="button"
                    onClick={() => onToggleForeshadowResolved(fs.id)}
                    style={{
                      marginTop: 6,
                      padding: "2px 8px",
                      fontSize: 10,
                      borderRadius: 4,
                      border: "1px solid #334155",
                      background: fs.status === "RESOLVED" ? "#064e3b" : "#1e293b",
                      color: fs.status === "RESOLVED" ? "#a7f3d0" : "#cbd5e1",
                      cursor: "pointer",
                    }}
                  >
                    {fs.status === "RESOLVED" ? "重新打开" : "标记已回收"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer: Cold Start Wizard Trigger */}
      <div style={{ padding: 10, borderTop: "1px solid #262a33" }}>
        <button
          type="button"
          onClick={onOpenColdStart}
          style={{
            width: "100%",
            padding: "6px 10px",
            fontSize: 12,
            borderRadius: 4,
            border: "1px solid #334155",
            background: "#1e293b",
            color: "#cbd5e1",
            cursor: "pointer",
          }}
        >
          存量长篇冷启动向导（3步）
        </button>
      </div>
    </aside>
  );
}
