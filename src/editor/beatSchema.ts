/**
 * DCS v1.2 — Desktop ProseMirror Topology & Boundary Guardrail
 * - Single ProseMirror instance per chapter: `doc -> beat+`
 * - Each `beat` node is an isolated block node carrying an immutable `beat_id`
 * - `appendTransaction` guardrail blocks Backspace/Delete/Ctrl+A from merging or
 *   destroying beat node boundaries; structural changes require explicit
 *   `splitBeat` / `mergeBeat` commands (flagged via transaction meta).
 * - Per-`beat_id` bucketed History manager so Ctrl+Z in Beat 5 never rolls back Beat 1.
 * - Soft chapter split advisory (>15,000 chars); NEVER virtual-unmounts DOM.
 */

import { Extension, Node, mergeAttributes } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Node as PmNode } from "@tiptap/pm/model";

export const EXPLICIT_BEAT_STRUCTURE_META = "dcs:explicitBeatStructure";
export const CHAPTER_SOFT_SPLIT_THRESHOLD = 15_000;

export type BeatContentStatus =
  | "OUTLINE_ONLY"
  | "DRAFT"
  | "MANUAL_EDITED"
  | "FINALIZED";

export type BeatContinuityMode =
  | "CONTINUE_SCENE"
  | "SOFT_TIME_SKIP"
  | "HARD_CUT"
  | "POV_SWITCH";

export interface BeatNodeSnapshot {
  beatId: string;
  text: string;
}

export interface BeatHistoryEntry {
  content: string;
  contentHash: string;
  timestamp: number;
}

export interface SoftSplitAdvisory {
  shouldShow: boolean;
  totalChars: number;
  threshold: number;
  virtualUnmount: false;
  message: string | null;
}

/**
 * Validates whether a proposed chapter beat structure mutation is allowed.
 * Rejects implicit beat deletion/merging unless `isExplicitCommand === true`.
 */
export function validateBeatBoundaryGuardrail(
  prevBeatIds: readonly string[],
  nextBeatIds: readonly string[],
  isExplicitCommand: boolean
): { allowed: boolean; reason?: string } {
  if (isExplicitCommand) {
    return { allowed: true };
  }
  if (prevBeatIds.length !== nextBeatIds.length) {
    return {
      allowed: false,
      reason:
        "BLOCKED_IMPLICIT_BEAT_BOUNDARY_CHANGE: use explicit splitBeat/mergeBeat",
    };
  }
  for (let i = 0; i < prevBeatIds.length; i++) {
    if (prevBeatIds[i] !== nextBeatIds[i]) {
      return {
        allowed: false,
        reason: `BLOCKED_BEAT_ID_MUTATION at index ${i}`,
      };
    }
  }
  return { allowed: true };
}

/**
 * [R2A-P0-02] Soft chapter split advisory (>15,000 chars); NEVER virtual-unmounts DOM.
 */
export function shouldShowSoftSplitBanner(totalChapterChars: number): boolean {
  return totalChapterChars > CHAPTER_SOFT_SPLIT_THRESHOLD;
}

export function getSoftSplitAdvisory(
  totalChapterChars: number
): SoftSplitAdvisory {
  const shouldShow = shouldShowSoftSplitBanner(totalChapterChars);
  return {
    shouldShow,
    totalChars: totalChapterChars,
    threshold: CHAPTER_SOFT_SPLIT_THRESHOLD,
    virtualUnmount: false,
    message: shouldShow
      ? `本章已超过 ${CHAPTER_SOFT_SPLIT_THRESHOLD.toLocaleString()} 字（当前 ${totalChapterChars.toLocaleString()} 字），建议拆分章节以保持最佳阅读体验。`
      : null,
  };
}

/**
 * Per-`beat_id` bucketed History manager.
 * Guarantees Undo/Redo in Beat 5 never silently rolls back Beat 1.
 */
export class BeatHistoryManager {
  private readonly maxDepth: number;
  private readonly undoStacks = new Map<string, BeatHistoryEntry[]>();
  private readonly redoStacks = new Map<string, BeatHistoryEntry[]>();

  constructor(maxDepth = 100) {
    this.maxDepth = maxDepth;
  }

  push(beatId: string, entry: BeatHistoryEntry): void {
    const stack = this.undoStacks.get(beatId) ?? [];
    stack.push(entry);
    if (stack.length > this.maxDepth) {
      stack.shift();
    }
    this.undoStacks.set(beatId, stack);
    this.redoStacks.set(beatId, []);
  }

  undo(beatId: string, current: BeatHistoryEntry): BeatHistoryEntry | null {
    const stack = this.undoStacks.get(beatId);
    if (!stack || stack.length === 0) {
      return null;
    }
    const previous = stack.pop()!;
    const redoStack = this.redoStacks.get(beatId) ?? [];
    redoStack.push(current);
    this.redoStacks.set(beatId, redoStack);
    return previous;
  }

  redo(beatId: string, current: BeatHistoryEntry): BeatHistoryEntry | null {
    const redoStack = this.redoStacks.get(beatId);
    if (!redoStack || redoStack.length === 0) {
      return null;
    }
    const next = redoStack.pop()!;
    const stack = this.undoStacks.get(beatId) ?? [];
    stack.push(current);
    this.undoStacks.set(beatId, stack);
    return next;
  }

  canUndo(beatId: string): boolean {
    return (this.undoStacks.get(beatId)?.length ?? 0) > 0;
  }

  canRedo(beatId: string): boolean {
    return (this.redoStacks.get(beatId)?.length ?? 0) > 0;
  }

  getBucketDepth(beatId: string): { undo: number; redo: number } {
    return {
      undo: this.undoStacks.get(beatId)?.length ?? 0,
      redo: this.redoStacks.get(beatId)?.length ?? 0,
    };
  }

  clearBucket(beatId: string): void {
    this.undoStacks.delete(beatId);
    this.redoStacks.delete(beatId);
  }
}

/**
 * Helper to extract ordered immutable `beat_id` list from a ProseMirror doc.
 */
function extractBeatIds(doc: PmNode): string[] {
  const ids: string[] = [];
  doc.forEach((node) => {
    if (node.type.name === "beat") {
      ids.push(String(node.attrs.beat_id ?? ""));
    }
  });
  return ids;
}

/**
 * Minimal structural interface for extracting per-beat text from a ProseMirror doc.
 * Compatible with real TipTap/ProseMirror `Node` objects and lightweight test mocks.
 */
export interface BeatDocLike {
  forEach: (
    callback: (node: {
      type: { name: string };
      attrs: Record<string, unknown>;
      textContent: string;
      content?: { size: number };
      textBetween?: (from: number, to: number, blockSeparator?: string) => string;
    }) => void
  ) => void;
}

/**
 * Extracts each top-level `beat` node's own text keyed by `node.attrs.beat_id`.
 * Never collapses the entire chapter into a single beat.
 */
export function extractBeatTextsFromDoc(doc: BeatDocLike): Record<string, string> {
  const result: Record<string, string> = {};
  doc.forEach((node) => {
    if (node.type.name !== "beat") return;
    const rawId = node.attrs?.beat_id;
    const beatId = typeof rawId === "string" ? rawId.trim() : String(rawId ?? "").trim();
    if (!beatId) return;
    if (typeof node.textBetween === "function" && node.content) {
      result[beatId] = node.textBetween(0, node.content.size, "\n");
    } else {
      result[beatId] = node.textContent ?? "";
    }
  });
  return result;
}

/**
 * Root document node strictly enforcing `doc -> beat+`.
 */
export const BeatDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "beat+",
});

/**
 * Custom isolated `beat` block node with immutable `beat_id`.
 */
export const BeatNode = Node.create({
  name: "beat",
  group: "block",
  content: "block+",
  defining: true,
  isolating: true,

  addAttributes() {
    return {
      beat_id: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-beat-id"),
        renderHTML: (attrs) =>
          attrs.beat_id ? { "data-beat-id": String(attrs.beat_id) } : {},
      },
      title: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-beat-title") ?? "",
        renderHTML: (attrs) =>
          attrs.title ? { "data-beat-title": String(attrs.title) } : {},
      },
      content_status: {
        default: "DRAFT" as BeatContentStatus,
        parseHTML: (el) => el.getAttribute("data-content-status") ?? "DRAFT",
        renderHTML: (attrs) => ({
          "data-content-status": String(attrs.content_status ?? "DRAFT"),
        }),
      },
      continuity_mode: {
        default: "CONTINUE_SCENE" as BeatContinuityMode,
        parseHTML: (el) =>
          el.getAttribute("data-continuity-mode") ?? "CONTINUE_SCENE",
        renderHTML: (attrs) => ({
          "data-continuity-mode": String(
            attrs.continuity_mode ?? "CONTINUE_SCENE"
          ),
        }),
      },
      is_flashback: {
        default: false,
        parseHTML: (el) => el.getAttribute("data-is-flashback") === "true",
        renderHTML: (attrs) =>
          attrs.is_flashback ? { "data-is-flashback": "true" } : {},
      },
    };
  },

  parseHTML() {
    return [{ tag: "section[data-beat-id]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "section",
      mergeAttributes(HTMLAttributes, { class: "dcs-beat-node" }),
      0,
    ];
  },
});

export const beatBoundaryGuardrailPluginKey = new PluginKey(
  "dcsBeatBoundaryGuardrail"
);

/**
 * TipTap extension attaching the `appendTransaction` boundary guardrail
 * plus explicit `splitBeat` / `mergeBeat` structural commands.
 */
export const BeatBoundaryGuardrail = Extension.create({
  name: "dcsBeatBoundaryGuardrail",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: beatBoundaryGuardrailPluginKey,
        appendTransaction(transactions, oldState, newState) {
          const docChanged = transactions.some((tr) => tr.docChanged);
          if (!docChanged) {
            return null;
          }
          const isExplicit = transactions.some(
            (tr) => tr.getMeta(EXPLICIT_BEAT_STRUCTURE_META) === true
          );
          const prevIds = extractBeatIds(oldState.doc);
          const nextIds = extractBeatIds(newState.doc);
          const check = validateBeatBoundaryGuardrail(
            prevIds,
            nextIds,
            isExplicit
          );
          if (check.allowed) {
            return null;
          }
          // Revert structural beat boundary mutation while preserving explicit command path.
          const restoreTr = newState.tr.replaceWith(
            0,
            newState.doc.content.size,
            oldState.doc.content
          );
          restoreTr.setMeta(EXPLICIT_BEAT_STRUCTURE_META, true);
          restoreTr.setMeta("addToHistory", false);
          return restoreTr;
        },
      }),
    ];
  },

  addCommands() {
    return {
      splitBeat:
        (newBeatId: string, newTitle = "") =>
        ({ state, dispatch }) => {
          const { $from } = state.selection;
          let beatDepth = -1;
          for (let d = $from.depth; d > 0; d--) {
            if ($from.node(d).type.name === "beat") {
              beatDepth = d;
              break;
            }
          }
          if (beatDepth === -1) {
            return false;
          }
          const beatNode = $from.node(beatDepth);
          const beatEndPos = $from.after(beatDepth);
          const paragraphType = state.schema.nodes.paragraph;
          const beatType = state.schema.nodes.beat;
          if (!paragraphType || !beatType) {
            return false;
          }
          if (dispatch) {
            const newBeat = beatType.create(
              {
                beat_id: newBeatId,
                title: newTitle,
                content_status: "DRAFT",
                continuity_mode: beatNode.attrs.continuity_mode ?? "CONTINUE_SCENE",
                is_flashback: false,
              },
              paragraphType.create()
            );
            const tr = state.tr
              .insert(beatEndPos, newBeat)
              .setMeta(EXPLICIT_BEAT_STRUCTURE_META, true);
            tr.setSelection(TextSelection.create(tr.doc, beatEndPos + 2));
            dispatch(tr);
          }
          return true;
        },

      mergeBeat:
        (sourceBeatId: string, targetBeatId: string) =>
        ({ state, dispatch }) => {
          if (sourceBeatId === targetBeatId) {
            return false;
          }
          let sourcePos = -1;
          let sourceNode: PmNode | null = null;
          let targetPos = -1;
          let targetNode: PmNode | null = null;

          state.doc.forEach((node, offset) => {
            if (node.type.name !== "beat") return;
            if (node.attrs.beat_id === sourceBeatId) {
              sourcePos = offset;
              sourceNode = node;
            } else if (node.attrs.beat_id === targetBeatId) {
              targetPos = offset;
              targetNode = node;
            }
          });

          if (!sourceNode || !targetNode || sourcePos < 0 || targetPos < 0) {
            return false;
          }
          if (dispatch) {
            const src = sourceNode as PmNode;
            const tgt = targetNode as PmNode;
            const tr = state.tr.setMeta(EXPLICIT_BEAT_STRUCTURE_META, true);
            if (sourcePos > targetPos) {
              tr.delete(sourcePos, sourcePos + src.nodeSize);
              tr.insert(targetPos + tgt.nodeSize - 1, src.content);
            } else {
              tr.insert(targetPos + tgt.nodeSize - 1, src.content);
              tr.delete(sourcePos, sourcePos + src.nodeSize);
            }
            dispatch(tr);
          }
          return true;
        },
    };
  },
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    dcsBeatBoundaryGuardrail: {
      splitBeat: (newBeatId: string, newTitle?: string) => ReturnType;
      mergeBeat: (sourceBeatId: string, targetBeatId: string) => ReturnType;
    };
  }
}
