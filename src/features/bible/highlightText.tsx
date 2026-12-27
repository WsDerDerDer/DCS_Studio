import type { ReactNode } from "react";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeTerms(terms: string[]): string[] {
  return Array.from(
    new Set(
      terms
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  ).sort((a, b) => b.length - a.length);
}

/**
 * Builds a concise plain-text excerpt centered around the first match.
 */
export function buildSnippet(
  content: string,
  terms: string[],
  maxLength = 96
): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (!normalized) return "（此场景暂无正文内容）";

  const cleanTerms = normalizeTerms(terms);
  let firstIdx = -1;
  for (const term of cleanTerms) {
    const idx = normalized.toLowerCase().indexOf(term.toLowerCase());
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }

  if (firstIdx === -1) {
    return normalized.length > maxLength
      ? `${normalized.slice(0, maxLength)}…`
      : normalized;
  }

  const start = Math.max(0, firstIdx - Math.floor(maxLength * 0.35));
  const end = Math.min(normalized.length, start + maxLength);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

export interface HighlightTextProps {
  text: string;
  terms: string[];
  className?: string;
}

/**
 * Safely highlights matched terms using React elements only (no innerHTML).
 */
export function HighlightText({ text, terms, className }: HighlightTextProps) {
  const cleanTerms = normalizeTerms(terms);
  if (cleanTerms.length === 0 || !text) {
    return <span className={className}>{text}</span>;
  }

  const pattern = new RegExp(`(${cleanTerms.map(escapeRegExp).join("|")})`, "gi");
  const lowerSet = new Set(cleanTerms.map((t) => t.toLowerCase()));
  const parts = text.split(pattern);

  const nodes: ReactNode[] = parts.map((part, index) => {
    if (lowerSet.has(part.toLowerCase())) {
      return (
        <mark key={`${index}_${part}`} className="dcs-bible-highlight">
          {part}
        </mark>
      );
    }
    return <span key={index}>{part}</span>;
  });

  return <span className={className}>{nodes}</span>;
}
