export type ExportScope = "book" | "volume" | "chapter";
export type ExportFormat = "txt" | "md" | "html";
export type ChapterHeadingStyle = "original" | "numbered" | "hidden";
export type SceneBreakStyle = "blank" | "stars" | "none";

export interface ExportChapterPayload {
  id: string;
  volumeName: string;
  title: string;
  scenes: string[];
}

export interface ExportFormatOptions {
  bookTitle: string;
  bookSummary: string;
  format: ExportFormat;
  includeTitlePage: boolean;
  chapterHeadingStyle: ChapterHeadingStyle;
  indentParagraphs: boolean;
  sceneBreakStyle: SceneBreakStyle;
}

export function formatChapterHeading(
  originalTitle: string,
  index: number,
  style: ChapterHeadingStyle
): string | null {
  if (style === "hidden") return null;
  if (style === "numbered") {
    const clean = originalTitle.trim();
    return `第 ${index + 1} 章${clean ? `  ${clean}` : ""}`;
  }
  return originalTitle.trim() || `第 ${index + 1} 章`;
}

function formatSceneText(raw: string, indentParagraphs: boolean): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        out.push("");
      }
      continue;
    }
    out.push(indentParagraphs ? `　　${trimmed}` : trimmed);
  }
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return out.join("\n");
}

export function buildExportText(
  chapters: ExportChapterPayload[],
  options: ExportFormatOptions
): string {
  const parts: string[] = [];

  if (options.includeTitlePage) {
    const title = options.bookTitle.trim() || "未命名作品";
    const summary = options.bookSummary.trim();
    if (options.format === "md") {
      parts.push(summary ? `# ${title}\n\n${summary}` : `# ${title}`);
    } else {
      parts.push(summary ? `${title}\n\n${summary}` : title);
    }
  }

  const sceneSep =
    options.sceneBreakStyle === "stars"
      ? "\n\n***\n\n"
      : options.sceneBreakStyle === "blank"
        ? "\n\n\n"
        : "\n\n";

  chapters.forEach((ch, idx) => {
    const chParts: string[] = [];
    const heading = formatChapterHeading(
      ch.title,
      idx,
      options.chapterHeadingStyle
    );
    if (heading) {
      chParts.push(options.format === "md" ? `## ${heading}` : heading);
    }
    const formattedScenes = ch.scenes
      .map((s) => formatSceneText(s, options.indentParagraphs))
      .filter((s) => s.length > 0);
    if (formattedScenes.length > 0) {
      chParts.push(formattedScenes.join(sceneSep));
    }
    if (chParts.length > 0) {
      parts.push(chParts.join("\n\n"));
    }
  });

  return parts.join("\n\n\n");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates a standalone offline printable HTML file string for download only.
 * Never rendered via dangerouslySetInnerHTML in React.
 */
export function buildPrintableHtml(
  chapters: ExportChapterPayload[],
  options: ExportFormatOptions
): string {
  const safeTitle = escapeHtml(options.bookTitle.trim() || "未命名作品");
  const safeSummary = escapeHtml(options.bookSummary.trim()).replace(
    /\n/g,
    "<br />"
  );

  const chunks: string[] = [];
  if (options.includeTitlePage) {
    chunks.push(
      `<header class="title-page"><h1>${safeTitle}</h1>${
        safeSummary ? `<p class="summary">${safeSummary}</p>` : ""
      }</header>`
    );
  }

  chapters.forEach((ch, idx) => {
    const heading = formatChapterHeading(
      ch.title,
      idx,
      options.chapterHeadingStyle
    );
    const bodyParts: string[] = [];
    if (heading) {
      bodyParts.push(`<h2>${escapeHtml(heading)}</h2>`);
    }
    const nonEmptyScenes = ch.scenes.filter((s) => s.trim().length > 0);
    nonEmptyScenes.forEach((scene, sIdx) => {
      if (sIdx > 0) {
        if (options.sceneBreakStyle === "stars") {
          bodyParts.push(`<div class="scene-break">***</div>`);
        } else if (options.sceneBreakStyle === "blank") {
          bodyParts.push(`<div class="scene-blank"></div>`);
        }
      }
      const formatted = formatSceneText(scene, options.indentParagraphs);
      for (const line of formatted.split("\n")) {
        if (!line.trim()) continue;
        bodyParts.push(`<p>${escapeHtml(line)}</p>`);
      }
    });
    if (bodyParts.length > 0) {
      chunks.push(`<section class="chapter">${bodyParts.join("\n")}</section>`);
    }
  });

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${safeTitle}</title>
  <style>
    body {
      max-width: 720px;
      margin: 48px auto;
      padding: 0 24px 64px;
      font-family: "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", Georgia, serif;
      font-size: 16px;
      line-height: 1.85;
      color: #1d1d1f;
      background: #ffffff;
    }
    .title-page {
      text-align: center;
      padding: 40px 0 48px;
      margin-bottom: 48px;
      border-bottom: 1px solid #e5e5ea;
    }
    h1 { font-size: 28px; margin: 0; letter-spacing: 0.04em; }
    .summary { color: #515154; margin-top: 16px; font-size: 14px; }
    .chapter { margin-bottom: 40px; page-break-after: auto; }
    h2 { font-size: 20px; margin: 0 0 18px; }
    p { margin: 0 0 0.85em; }
    .scene-break { text-align: center; color: #86868b; letter-spacing: 0.35em; margin: 24px 0; }
    .scene-blank { height: 18px; }
  </style>
</head>
<body>
${chunks.join("\n")}
</body>
</html>`;
}

export function sanitizeFilename(raw: string): string {
  return (
    raw
      .trim()
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/\s+/g, "_")
      .slice(0, 60) || "导出书稿"
  );
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
