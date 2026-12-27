export type DiffOpKind = "equal" | "delete" | "insert";

export interface DiffSegment {
  kind: DiffOpKind;
  text: string;
}

export interface DiffStats {
  addedChars: number;
  removedChars: number;
  unchangedChars: number;
}

/**
 * 将中文/英文混合文本切分为适合阅读审阅的语义片段：
 * - 中文按单字或标点边界切分，便于精准定位改动
 * - 连续英文/数字/空白保持为整块，避免碎片化
 */
function tokenizeForDiff(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 换行符单独成块，保留段落结构
    if (ch === "\n") {
      tokens.push("\n");
      i += 1;
      continue;
    }

    // 连续空白
    if (ch === " " || ch === "\t" || ch === "\u3000") {
      let j = i + 1;
      while (
        j < text.length &&
        (text[j] === " " || text[j] === "\t" || text[j] === "\u3000")
      ) {
        j += 1;
      }
      tokens.push(text.slice(i, j));
      i = j;
      continue;
    }

    // 连续 ASCII 字母或数字
    if (/[A-Za-z0-9]/.test(ch)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9]/.test(text[j])) {
        j += 1;
      }
      tokens.push(text.slice(i, j));
      i = j;
      continue;
    }

    // 其他字符（汉字、全角标点等）按 Unicode 码点切分
    const cp = text.codePointAt(i);
    if (cp !== undefined && cp > 0xffff) {
      tokens.push(text.slice(i, i + 2));
      i += 2;
    } else {
      tokens.push(ch);
      i += 1;
    }
  }

  return tokens;
}

/**
 * 按句切分（用于长文本退化策略，避免超长文本 O(N*M) 内存暴涨）。
 */
function tokenizeByClause(text: string): string[] {
  if (!text) return [];
  const parts: string[] = [];
  let buf = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    buf += ch;
    if (
      ch === "。" ||
      ch === "！" ||
      ch === "？" ||
      ch === "；" ||
      ch === "\n" ||
      ch === "." ||
      ch === "!" ||
      ch === "?"
    ) {
      parts.push(buf);
      buf = "";
    }
  }
  if (buf) parts.push(buf);
  return parts;
}

function mergeSegments(raw: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === seg.kind) {
      prev.text += seg.text;
    } else {
      merged.push({ kind: seg.kind, text: seg.text });
    }
  }
  return merged;
}

/**
 * 计算两个 token 序列的 LCS diff。
 */
function lcsDiff(a: string[], b: string[]): DiffSegment[] {
  const n = a.length;
  const m = b.length;

  // 裁剪共同前后缀以显著降低矩阵规模
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    a[n - 1 - suffix] === b[m - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, n - suffix);
  const midB = b.slice(prefix, m - suffix);
  const mn = midA.length;
  const mm = midB.length;

  const out: DiffSegment[] = [];
  if (prefix > 0) {
    out.push({ kind: "equal", text: a.slice(0, prefix).join("") });
  }

  if (mn === 0 && mm > 0) {
    out.push({ kind: "insert", text: midB.join("") });
  } else if (mm === 0 && mn > 0) {
    out.push({ kind: "delete", text: midA.join("") });
  } else if (mn > 0 && mm > 0) {
    // 防止超大矩阵消耗过多内存
    if (mn * mm > 160_000) {
      out.push({ kind: "delete", text: midA.join("") });
      out.push({ kind: "insert", text: midB.join("") });
    } else {
      const cols = mm + 1;
      const dp = new Uint32Array((mn + 1) * cols);

      for (let i = mn - 1; i >= 0; i -= 1) {
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = mm - 1; j >= 0; j -= 1) {
          if (midA[i] === midB[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < mn && j < mm) {
        if (midA[i] === midB[j]) {
          out.push({ kind: "equal", text: midA[i] });
          i += 1;
          j += 1;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
          out.push({ kind: "delete", text: midA[i] });
          i += 1;
        } else {
          out.push({ kind: "insert", text: midB[j] });
          j += 1;
        }
      }
      while (i < mn) {
        out.push({ kind: "delete", text: midA[i] });
        i += 1;
      }
      while (j < mm) {
        out.push({ kind: "insert", text: midB[j] });
        j += 1;
      }
    }
  }

  if (suffix > 0) {
    out.push({ kind: "equal", text: a.slice(n - suffix).join("") });
  }

  return mergeSegments(out);
}

/**
 * 纯 React 文本对比引擎：严禁返回 HTML 字符串，仅返回结构化片段供 JSX <span> 渲染。
 */
export function computeTextDiff(
  originalText: string,
  revisedText: string
): DiffSegment[] {
  if (originalText === revisedText) {
    return originalText ? [{ kind: "equal", text: originalText }] : [];
  }
  if (!originalText) {
    return revisedText ? [{ kind: "insert", text: revisedText }] : [];
  }
  if (!revisedText) {
    return [{ kind: "delete", text: originalText }];
  }

  const charTokensA = tokenizeForDiff(originalText);
  const charTokensB = tokenizeForDiff(revisedText);

  if (charTokensA.length * charTokensB.length <= 160_000) {
    return lcsDiff(charTokensA, charTokensB);
  }

  // 超长章节对比时自动切换为句级对比，保证流畅无卡顿
  return lcsDiff(tokenizeByClause(originalText), tokenizeByClause(revisedText));
}

export function computeDiffStats(segments: DiffSegment[]): DiffStats {
  let addedChars = 0;
  let removedChars = 0;
  let unchangedChars = 0;

  for (const seg of segments) {
    const len = Array.from(seg.text).filter((c) => !/\s/.test(c)).length;
    if (seg.kind === "insert") {
      addedChars += len;
    } else if (seg.kind === "delete") {
      removedChars += len;
    } else {
      unchangedChars += len;
    }
  }

  return { addedChars, removedChars, unchangedChars };
}
