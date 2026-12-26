import { useState } from "react";
import {
  estimateWorstCaseCostCny,
  partitionPreviewEntities,
  type BeatItem,
  type EntityItem,
} from "../store/workspaceStore";

export interface BeatPreviewBarProps {
  beat: BeatItem | null;
  entities: EntityItem[];
  permanentIgnoredAliases: string[];
  onToggleHardCut: (beatId: string) => void;
  onToggleRequiredEntity: (beatId: string, entityId: string) => void;
  onIgnoreOnce: (beatId: string, entityId: string) => void;
  onIgnorePermanently: (alias: string) => void;
}

export function BeatPreviewBar({
  beat,
  entities,
  permanentIgnoredAliases,
  onToggleHardCut,
  onToggleRequiredEntity,
  onIgnoreOnce,
  onIgnorePermanently,
}: BeatPreviewBarProps) {
  const [expandedAuto, setExpandedAuto] = useState(false);

  if (!beat) return null;

  const { requiredEntities, autoCandidateEntities, totalAutoMatches, overflowCount } =
    partitionPreviewEntities(entities, beat, permanentIgnoredAliases, 8);
  const isHardCut = beat.continuity_mode === "HARD_CUT";
  const costBadge = estimateWorstCaseCostCny(beat.content.length + beat.intent.length);

  return (
    <div
      style={{
        padding: "8px 14px",
        borderBottom: "1px solid #20242c",
        background: "#12151c",
        fontSize: 11,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      {/* Upper Row: Required Entities (solid pills) + Hard Cut Switch + 0% Cache Hit Cost Badge */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ color: "#94a3b8", fontWeight: 600 }}>必载：</span>
          {requiredEntities.length === 0 ? (
            <span style={{ color: "#64748b" }}>无显式勾选/Pin</span>
          ) : (
            requiredEntities.map((ent) => (
              <span
                key={ent.id}
                onClick={() => onToggleRequiredEntity(beat.beat_id, ent.id)}
                title={ent.is_pinned ? "全局 Pin 锁定" : "点击取消必载"}
                style={{
                  background: "#1e3a5f",
                  border: "1px solid #3b82f6",
                  color: "#dbeafe",
                  padding: "1px 8px",
                  borderRadius: 999,
                  cursor: ent.is_pinned ? "default" : "pointer",
                  fontWeight: 500,
                }}
              >
                {ent.is_pinned ? "📌 " : ""}
                {ent.name}
              </span>
            ))
          )}

          {beat.autoSwitched && (
            <span
              style={{
                border: "1px dashed #f59e0b",
                color: "#fcd34d",
                padding: "1px 6px",
                borderRadius: 4,
                fontSize: 10,
              }}
            >
              自动预选 {beat.continuity_mode}
              {beat.autoSwitchReason === "POV_CHANGED"
                ? "（POV 变更）"
                : beat.autoSwitchReason === "LOCATION_CHANGED"
                  ? "（地点变更）"
                  : ""}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {/* Permanent "One-click isolate previous context (Hard Cut)" toggle */}
          <button
            type="button"
            onClick={() => onToggleHardCut(beat.beat_id)}
            style={{
              padding: "2px 8px",
              borderRadius: 4,
              border: isHardCut ? "1px solid #f97316" : "1px solid #334155",
              background: isHardCut ? "#431407" : "#1c2029",
              color: isHardCut ? "#fdba74" : "#cbd5e1",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: isHardCut ? 600 : 400,
            }}
          >
            {isHardCut ? "已开启：一键隔离上文（硬切）" : "一键隔离上文（硬切）"}
          </button>

          {/* 0% Cache Hit Worst-case Cost Badge */}
          <span
            style={{
              padding: "2px 7px",
              borderRadius: 4,
              background: "#1c2029",
              border: "1px solid #2e3440",
              color: "#a7f3d0",
              fontSize: 10,
              whiteSpace: "nowrap",
            }}
          >
            预估 {costBadge}
          </span>
        </div>
      </div>

      {/* Lower Row: Collapsible Auto-Scanned Candidates (Top-8) */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => setExpandedAuto((v) => !v)}
          style={{
            background: "transparent",
            border: "none",
            color: "#94a3b8",
            cursor: "pointer",
            padding: 0,
            fontSize: 11,
          }}
        >
          {expandedAuto ? "▾" : "▸"} 自动扫描候选（{autoCandidateEntities.length}
          {overflowCount > 0 ? ` / 共 ${totalAutoMatches}` : ""}，Top-8 上限）
        </button>

        {expandedAuto &&
          (autoCandidateEntities.length === 0 ? (
            <span style={{ color: "#64748b" }}>无更多候选</span>
          ) : (
            autoCandidateEntities.map((ent) => (
              <span
                key={ent.id}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                  border: "1px dashed #475569",
                  background: "#181c24",
                  color: "#cbd5e1",
                  padding: "1px 6px",
                  borderRadius: 999,
                }}
              >
                <span
                  style={{ cursor: "pointer" }}
                  title="点击加入必载"
                  onClick={() => onToggleRequiredEntity(beat.beat_id, ent.id)}
                >
                  {ent.name}
                </span>
                <button
                  type="button"
                  onClick={() => onIgnoreOnce(beat.beat_id, ent.id)}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "#94a3b8",
                    cursor: "pointer",
                    fontSize: 10,
                    padding: "0 2px",
                  }}
                >
                  本次忽略
                </button>
                <button
                  type="button"
                  onClick={() => onIgnorePermanently(ent.name)}
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "#f87171",
                    cursor: "pointer",
                    fontSize: 10,
                    padding: "0 2px",
                  }}
                >
                  永久忽略
                </button>
              </span>
            ))
          ))}
      </div>
    </div>
  );
}
