import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  SegmentedControl,
  Toggle,
} from "../../design-system/components";
import { isTauriRuntime } from "../../services/ipc/client";
import type {
  BeatRecord,
  ChapterRecord,
  ProjectRecord,
  WorkspaceChapterRecord,
} from "../../services/ipc/types";
import {
  listAllProjectBeats,
  listChapterNodes,
  listChapters,
  listEntities,
  listForeshadowings,
  listLinksForNote,
  listProjects,
  listResearchNotes,
  saveTextFile,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";
import {
  buildExportText,
  buildPrintableHtml,
  formatByteSize,
  formatChapterHeading,
  sanitizeFilename,
  type ChapterHeadingStyle,
  type ExportChapterPayload,
  type ExportFormat,
  type ExportScope,
  type SceneBreakStyle,
} from "./exportFormatter";
import "./export.css";

export interface ExportPageProps {
  bookId: string;
  bookTitle?: string;
}

const PREVIEW_CHAR_LIMIT = 30_000;

function triggerBlobDownload(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function countNovelChars(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export function ExportPage({ bookId, bookTitle }: ExportPageProps) {
  const pushToast = useToastStore((s) => s.pushToast);

  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [volumes, setVolumes] = useState<WorkspaceChapterRecord[]>([]);
  const [chapters, setChapters] = useState<ChapterRecord[]>([]);
  const [allBeats, setAllBeats] = useState<BeatRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [scope, setScope] = useState<ExportScope>("book");
  const [selectedVolumeId, setSelectedVolumeId] = useState<string>("");
  const [selectedChapterId, setSelectedChapterId] = useState<string>("");

  const [format, setFormat] = useState<ExportFormat>("md");
  const [includeTitlePage, setIncludeTitlePage] = useState(true);
  const [chapterHeadingStyle, setChapterHeadingStyle] =
    useState<ChapterHeadingStyle>("original");
  const [indentParagraphs, setIndentParagraphs] = useState(true);
  const [sceneBreakStyle, setSceneBreakStyle] =
    useState<SceneBreakStyle>("stars");

  const [backingUp, setBackingUp] = useState(false);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    void (async () => {
      try {
        const [projList, nodeList, chList, beatsList] = await Promise.all([
          listProjects(true),
          listChapterNodes(bookId, false),
          listChapters(bookId, false),
          listAllProjectBeats(bookId),
        ]);
        if (!mounted) return;
        const found = projList.find((p) => p.id === bookId) ?? null;
        setProject(found);

        const volNodes = nodeList
          .filter((n) => n.node_type === "VOLUME")
          .sort((a, b) => a.sort_key.localeCompare(b.sort_key));
        setVolumes(volNodes);
        setSelectedVolumeId((prev) =>
          prev && volNodes.some((v) => v.id === prev)
            ? prev
            : volNodes[0]?.id ?? ""
        );

        setChapters(chList);
        setAllBeats(beatsList);
        setSelectedChapterId((prev) =>
          prev && chList.some((c) => c.id === prev) ? prev : chList[0]?.id ?? ""
        );
      } catch (err) {
        if (mounted) {
          pushToast(
            `加载作品目录失败：${err instanceof Error ? err.message : String(err)}`,
            { tone: "error" }
          );
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [bookId, pushToast]);

  const targetChapters = useMemo(() => {
    if (scope === "chapter") {
      return chapters.filter((c) => c.id === selectedChapterId);
    }
    if (scope === "volume") {
      return chapters.filter((c) => c.parent_id === selectedVolumeId);
    }
    return chapters;
  }, [chapters, scope, selectedChapterId, selectedVolumeId]);

  const beatsByChapter = useMemo(() => {
    const map = new Map<string, BeatRecord[]>();
    for (const beat of allBeats) {
      const list = map.get(beat.chapter_id) ?? [];
      list.push(beat);
      map.set(beat.chapter_id, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.sort_key.localeCompare(b.sort_key));
    }
    return map;
  }, [allBeats]);

  const chapterPayloads = useMemo<ExportChapterPayload[]>(() => {
    return targetChapters.map((ch) => ({
      id: ch.id,
      volumeName: ch.volume_name,
      title: ch.title,
      scenes: (beatsByChapter.get(ch.id) ?? [])
        .map((b) => b.content.trim())
        .filter((s) => s.length > 0),
    }));
  }, [beatsByChapter, targetChapters]);

  const resolvedTitle = bookTitle || project?.title || "未命名作品";
  const resolvedSummary = project?.summary ?? "";

  const formatOptions = useMemo(
    () => ({
      bookTitle: resolvedTitle,
      bookSummary: resolvedSummary,
      format,
      includeTitlePage,
      chapterHeadingStyle,
      indentParagraphs,
      sceneBreakStyle,
    }),
    [
      chapterHeadingStyle,
      format,
      includeTitlePage,
      indentParagraphs,
      resolvedSummary,
      resolvedTitle,
      sceneBreakStyle,
    ]
  );

  const exportOutputString = useMemo(() => {
    if (format === "html") {
      return buildPrintableHtml(chapterPayloads, formatOptions);
    }
    return buildExportText(chapterPayloads, formatOptions);
  }, [chapterPayloads, format, formatOptions]);

  const previewTruncated = exportOutputString.length > PREVIEW_CHAR_LIMIT;
  const previewMarkdownText = useMemo(
    () =>
      previewTruncated
        ? exportOutputString.slice(0, PREVIEW_CHAR_LIMIT)
        : exportOutputString,
    [exportOutputString, previewTruncated]
  );

  const previewChapterPayloads = useMemo<ExportChapterPayload[]>(() => {
    if (!previewTruncated) return chapterPayloads;
    const out: ExportChapterPayload[] = [];
    let remaining = PREVIEW_CHAR_LIMIT;
    for (const ch of chapterPayloads) {
      if (remaining <= 0) break;
      const scenes: string[] = [];
      for (const sc of ch.scenes) {
        if (remaining <= 0) break;
        if (sc.length <= remaining) {
          scenes.push(sc);
          remaining -= sc.length;
        } else {
          scenes.push(sc.slice(0, remaining));
          remaining = 0;
        }
      }
      out.push({ ...ch, scenes });
    }
    return out;
  }, [chapterPayloads, previewTruncated]);

  const plainCopyString = useMemo(
    () =>
      buildExportText(chapterPayloads, {
        ...formatOptions,
        format: format === "md" ? "md" : "txt",
      }),
    [chapterPayloads, format, formatOptions]
  );

  const stats = useMemo(() => {
    const sceneCount = chapterPayloads.reduce(
      (sum, ch) => sum + ch.scenes.length,
      0
    );
    const wordCount = chapterPayloads.reduce(
      (sum, ch) =>
        sum + ch.scenes.reduce((sSum, sc) => sSum + countNovelChars(sc), 0),
      0
    );
    const byteSize = new TextEncoder().encode(exportOutputString).length;
    return {
      chapterCount: chapterPayloads.length,
      sceneCount,
      wordCount,
      byteSize,
    };
  }, [chapterPayloads, exportOutputString]);

  const saveOutputFile = useCallback(
    async (content: string, filename: string, mimeType: string) => {
      if (isTauriRuntime()) {
        const res = await saveTextFile(filename, content);
        pushToast(`已保存至 ${res.saved_path}（${formatByteSize(res.bytes)}）`);
        return;
      }
      triggerBlobDownload(content, filename, mimeType);
      pushToast(`已导出「${filename}」`);
    },
    [pushToast]
  );

  const handleExportFile = async () => {
    if (targetChapters.length === 0) {
      pushToast("当前导出范围内没有章节。");
      return;
    }

    const baseName =
      scope === "chapter" && targetChapters[0]
        ? `${resolvedTitle}_${targetChapters[0].title}`
        : scope === "volume"
          ? `${resolvedTitle}_${volumes.find((v) => v.id === selectedVolumeId)?.title ?? "选定卷"}`
          : resolvedTitle;
    const safeName = sanitizeFilename(baseName);

    setExporting(true);
    try {
      const ext = format === "md" ? "md" : format === "html" ? "html" : "txt";
      const mime =
        format === "md"
          ? "text/markdown;charset=utf-8"
          : format === "html"
            ? "text/html;charset=utf-8"
            : "text/plain;charset=utf-8";
      await saveOutputFile(exportOutputString, `${safeName}.${ext}`, mime);
    } catch (err) {
      pushToast(`导出失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: "error",
      });
    } finally {
      setExporting(false);
    }
  };

  const handleCopyAll = async () => {
    if (!plainCopyString.trim()) {
      pushToast("当前没有可复制的正文内容。");
      return;
    }
    try {
      await navigator.clipboard.writeText(plainCopyString);
      pushToast(`已复制全部正文（约 ${stats.wordCount.toLocaleString()} 字）`);
    } catch {
      pushToast("复制失败，请检查剪贴板权限。", { tone: "error" });
    }
  };

  const handleBackupSnapshot = async () => {
    setBackingUp(true);
    try {
      const [
        allNodes,
        allChapters,
        beatsList,
        entities,
        foreshadowings,
        researchNotes,
      ] = await Promise.all([
        listChapterNodes(bookId, false),
        listChapters(bookId, false),
        listAllProjectBeats(bookId),
        listEntities(bookId),
        listForeshadowings(bookId),
        listResearchNotes({ projectId: bookId, limit: 500 }),
      ]);
      const linksNested = await Promise.all(
        researchNotes.map((n) => listLinksForNote(n.id).catch(() => []))
      );
      const researchLinks = linksNested
        .flat()
        .filter((l) => l.project_id === bookId);

      const beatsMap: Record<string, BeatRecord[]> = {};
      for (const ch of allChapters) beatsMap[ch.id] = [];
      for (const beat of beatsList) {
        if (!beatsMap[beat.chapter_id]) beatsMap[beat.chapter_id] = [];
        beatsMap[beat.chapter_id]!.push(beat);
      }

      const snapshot = {
        formatVersion: "2.2",
        exportedAt: new Date().toISOString(),
        book: project ?? { id: bookId, title: resolvedTitle },
        structure: allNodes,
        chapters: allChapters.map((ch) => ({
          id: ch.id,
          title: ch.title,
          volumeName: ch.volume_name,
          targetWordCount: ch.target_word_count,
          scenes: beatsMap[ch.id] ?? [],
        })),
        entities,
        foreshadowings,
        researchNotes,
        researchLinks,
      };

      const stamp = new Date().toISOString().slice(0, 10);
      const filename = `${sanitizeFilename(resolvedTitle)}_完整备份_${stamp}.json`;
      await saveOutputFile(
        JSON.stringify(snapshot, null, 2),
        filename,
        "application/json;charset=utf-8"
      );
    } catch (err) {
      pushToast(`备份失败：${err instanceof Error ? err.message : String(err)}`, {
        tone: "error",
      });
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <div className="dcs-export">
      <aside className="dcs-export__sidebar">
        <div className="dcs-export__section">
          <h3 className="dcs-export__section-title">导出范围</h3>
          <div className="dcs-export__radio-list">
            <label
              className={`dcs-export__radio-item ${scope === "book" ? "is-active" : ""}`}
            >
              <input
                type="radio"
                name="export-scope"
                checked={scope === "book"}
                onChange={() => setScope("book")}
              />
              <span>整本书（{chapters.length} 章）</span>
            </label>

            <label
              className={`dcs-export__radio-item ${scope === "volume" ? "is-active" : ""}`}
            >
              <input
                type="radio"
                name="export-scope"
                checked={scope === "volume"}
                onChange={() => setScope("volume")}
                disabled={volumes.length === 0}
              />
              <span>按卷导出</span>
            </label>
            {scope === "volume" && volumes.length > 0 ? (
              <select
                className="dcs-select"
                value={selectedVolumeId}
                onChange={(e) => setSelectedVolumeId(e.target.value)}
                aria-label="选择要导出的卷"
              >
                {volumes.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))}
              </select>
            ) : null}

            <label
              className={`dcs-export__radio-item ${scope === "chapter" ? "is-active" : ""}`}
            >
              <input
                type="radio"
                name="export-scope"
                checked={scope === "chapter"}
                onChange={() => setScope("chapter")}
                disabled={chapters.length === 0}
              />
              <span>指定单章</span>
            </label>
            {scope === "chapter" && chapters.length > 0 ? (
              <select
                className="dcs-select"
                value={selectedChapterId}
                onChange={(e) => setSelectedChapterId(e.target.value)}
                aria-label="选择要导出的章节"
              >
                {chapters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.title}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </div>

        <div className="dcs-export__section">
          <h3 className="dcs-export__section-title">导出格式</h3>
          <SegmentedControl<ExportFormat>
            ariaLabel="导出格式选择"
            value={format}
            onChange={setFormat}
            options={[
              { value: "txt", label: "纯文本" },
              { value: "md", label: "Markdown" },
              { value: "html", label: "打印排版稿" },
            ]}
          />
        </div>

        <div className="dcs-export__section">
          <h3 className="dcs-export__section-title">排版选项</h3>
          <div className="dcs-export__card">
            <div className="dcs-export__option-row">
              <span>包含书名与简介扉页</span>
              <Toggle
                checked={includeTitlePage}
                onChange={setIncludeTitlePage}
                ariaLabel="包含书名与简介扉页"
              />
            </div>

            <div className="dcs-export__option-row">
              <span>首行缩进（两格）</span>
              <Toggle
                checked={indentParagraphs}
                onChange={setIndentParagraphs}
                ariaLabel="段首全角缩进两格"
              />
            </div>

            <div
              className="dcs-export__option-row"
              style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}
            >
              <span>章节编号格式</span>
              <select
                className="dcs-select"
                value={chapterHeadingStyle}
                onChange={(e) =>
                  setChapterHeadingStyle(e.target.value as ChapterHeadingStyle)
                }
                aria-label="章节编号格式"
              >
                <option value="original">保留原章节标题</option>
                <option value="numbered">自动编号（第 1 章）</option>
                <option value="hidden">不包含章标题</option>
              </select>
            </div>

            <div
              className="dcs-export__option-row"
              style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}
            >
              <span>场景分隔线</span>
              <select
                className="dcs-select"
                value={sceneBreakStyle}
                onChange={(e) =>
                  setSceneBreakStyle(e.target.value as SceneBreakStyle)
                }
                aria-label="场景分隔线样式"
              >
                <option value="blank">留空行</option>
                <option value="stars">星号（***）</option>
                <option value="none">不分隔</option>
              </select>
            </div>
          </div>
        </div>

        <div className="dcs-export__actions">
          <Button
            variant="primary"
            size="lg"
            loading={exporting}
            onClick={() => void handleExportFile()}
            disabled={loading || targetChapters.length === 0}
          >
            导出文件
          </Button>
          <Button
            variant="secondary"
            onClick={() => void handleCopyAll()}
            disabled={loading || !plainCopyString.trim()}
          >
            复制全部正文
          </Button>
          {format === "html" ? (
            <Button
              variant="ghost"
              onClick={() => window.print()}
              disabled={loading || targetChapters.length === 0}
            >
              打印 / 另存为 PDF
            </Button>
          ) : null}
        </div>

        <div className="dcs-export__backup-card">
          <h3 className="dcs-export__backup-title">作品安全备份</h3>
          <p className="dcs-export__backup-desc">
            你的所有书稿与大纲均安全保存在本机设备中。建议定期导出一份完整备份文件，以便换机或归档留存。
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={backingUp}
            onClick={() => void handleBackupSnapshot()}
            disabled={loading}
          >
            {backingUp ? "正在生成备份…" : "导出完整备份文件"}
          </Button>
        </div>
      </aside>

      <main className="dcs-export__preview-pane">
        <div className="dcs-export__preview-bar">
          <span>
            实时预览 ·{" "}
            {format === "md"
              ? "Markdown 排版稿"
              : format === "html"
                ? "打印排版稿"
                : "纯文本稿"}
          </span>
          <span>
            {stats.chapterCount} 章 · {stats.sceneCount} 场 ·{" "}
            {stats.wordCount.toLocaleString()} 字 · 约{" "}
            {formatByteSize(stats.byteSize)}
          </span>
        </div>

        {previewTruncated ? (
          <div
            style={{
              padding: "6px 16px",
              fontSize: 12,
              color: "var(--text-secondary)",
              background: "var(--semantic-amber-soft)",
              borderBottom: "1px solid var(--semantic-amber-border)",
              flexShrink: 0,
            }}
          >
            预览仅展示前 30,000 字，导出文件将包含全部内容
          </div>
        ) : null}

        <div className="dcs-export__preview-scroll">
          {loading ? (
            <div className="dcs-export__empty">正在生成排版预览…</div>
          ) : chapterPayloads.length === 0 ? (
            <div className="dcs-export__empty">
              当前范围内还没有可导出的章节正文。
            </div>
          ) : format === "md" ? (
            <article className="dcs-export__paper dcs-export__paper--mono">
              <pre
                style={{
                  margin: 0,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  fontFamily: "inherit",
                }}
              >
                {previewMarkdownText || "（暂无正文内容）"}
              </pre>
            </article>
          ) : (
            <article className="dcs-export__paper">
              {includeTitlePage ? (
                <header className="dcs-export__title-page">
                  <h1 className="dcs-export__book-title">{resolvedTitle}</h1>
                  {resolvedSummary.trim() ? (
                    <p className="dcs-export__book-summary">
                      {resolvedSummary.trim()}
                    </p>
                  ) : null}
                </header>
              ) : null}

              {previewChapterPayloads.map((ch, idx) => {
                const heading = formatChapterHeading(
                  ch.title,
                  idx,
                  chapterHeadingStyle
                );
                return (
                  <section key={ch.id} className="dcs-export__chapter-block">
                    {heading ? (
                      <h2 className="dcs-export__chapter-heading">{heading}</h2>
                    ) : null}
                    {ch.scenes.length === 0 ? (
                      <p
                        className="dcs-export__paragraph"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        （本章暂无正文）
                      </p>
                    ) : (
                      ch.scenes.map((scene, sIdx) => (
                        <div key={`${ch.id}-s-${sIdx}`}>
                          {sIdx > 0 ? (
                            sceneBreakStyle === "stars" ? (
                              <div className="dcs-export__scene-break">***</div>
                            ) : sceneBreakStyle === "blank" ? (
                              <div className="dcs-export__scene-blank" />
                            ) : null
                          ) : null}
                          {scene
                            .replace(/\r\n/g, "\n")
                            .split("\n")
                            .map((line) => line.trim())
                            .filter((line) => line.length > 0)
                            .map((line, pIdx) => (
                              <p
                                key={`${ch.id}-s-${sIdx}-p-${pIdx}`}
                                className="dcs-export__paragraph"
                              >
                                {indentParagraphs ? `　　${line}` : line}
                              </p>
                            ))}
                        </div>
                      ))
                    )}
                  </section>
                );
              })}
            </article>
          )}
        </div>
      </main>
    </div>
  );
}
