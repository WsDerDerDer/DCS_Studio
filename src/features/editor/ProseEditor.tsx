import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  BeatBoundaryGuardrail,
  BeatDocument,
  BeatHistoryManager,
  BeatNode,
  extractBeatTextsFromDoc,
  getSoftSplitAdvisory,
} from "../../editor/beatSchema";
import { ImeCommandQueue, countNovelWords } from "../../editor/imeQueue";
import { useTheme } from "../../design-system/hooks/useTheme";
import { Button } from "../../design-system/components";
import {
  DEFAULT_SCENE_CONTINUITY,
  SCENE_CONTINUITY_LABELS,
  type BeatRecord,
  type SceneContinuity,
} from "../../services/ipc/types";
import { usePasteSanitizer } from "./usePasteSanitizer";

function buildBeatDocJson(beats: readonly BeatRecord[]) {
  const safeBeats =
    beats.length > 0
      ? beats
      : [
          {
            id: "empty_placeholder",
            title: "场景 1",
            content: "",
            continuity_mode: DEFAULT_SCENE_CONTINUITY,
            is_flashback: false,
          },
        ];

  return {
    type: "doc",
    content: safeBeats.map((b) => {
      const paragraphs = (b.content ?? "").split("\n");
      const content = paragraphs.map((line) =>
        line.length > 0
          ? { type: "paragraph", content: [{ type: "text", text: line }] }
          : { type: "paragraph" }
      );
      return {
        type: "beat",
        attrs: {
          beat_id: b.id,
          title: b.title,
          content_status: "DRAFT",
          continuity_mode: b.continuity_mode,
          is_flashback: b.is_flashback,
        },
        content,
      };
    }),
  };
}

export interface EditorSelectionInfo {
  text: string;
  beatId: string | null;
  localStart?: number;
  localEnd?: number;
  top: number;
  left: number;
}

export interface ProseEditorProps {
  chapterId: string;
  chapterTitle: string;
  beats: readonly BeatRecord[];
  anchorBeatId?: string | null;
  /** Increment to force-sync ProseMirror document after AI apply or revision restore. */
  contentRevision?: number;
  onChapterTitleChange: (title: string) => void;
  onBeatTextChange: (beatId: string, content: string, baseHash: string) => void;
  onUpdateBeatMeta: (
    beatId: string,
    patch: {
      title?: string;
      intent?: string;
      continuity_mode?: SceneContinuity;
      is_flashback?: boolean;
    }
  ) => void;
  onSplitBeat: (beatId: string, splitCp: number) => void;
  onMergeWithNext: (leftBeatId: string, rightBeatId: string) => void;
  onSelectionChange?: (selection: EditorSelectionInfo | null) => void;
}

export interface ProseEditorHandle {
  insertAtCursor: (text: string) => boolean;
}

export const ProseEditor = forwardRef<ProseEditorHandle, ProseEditorProps>(
  function ProseEditor(
    {
      chapterId,
      chapterTitle,
      beats,
      anchorBeatId,
      contentRevision = 0,
      onChapterTitleChange,
      onBeatTextChange,
      onUpdateBeatMeta,
      onSplitBeat,
      onMergeWithNext,
      onSelectionChange,
    },
    ref
  ) {
  const { typography } = useTheme();
  const { processPaste } = usePasteSanitizer();
  const historyRef = useRef(new BeatHistoryManager(100));
  const lastTextsRef = useRef<Record<string, string>>({});
  const beatMapRef = useRef<Map<string, BeatRecord>>(new Map());
  const imeQueueRef = useRef<ImeCommandQueue | null>(null);
  const [titleDraft, setTitleDraft] = useState(chapterTitle);
  const [popoverBeatId, setPopoverBeatId] = useState<string | null>(null);
  const [metaTitle, setMetaTitle] = useState("");
  const [metaIntent, setMetaIntent] = useState("");
  const [metaContinuity, setMetaContinuity] =
    useState<SceneContinuity>(DEFAULT_SCENE_CONTINUITY);
  const [metaFlashback, setMetaFlashback] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const lastCleanDocSizeRef = useRef<number | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  beatMapRef.current = useMemo(() => {
    const map = new Map<string, BeatRecord>();
    for (const b of beats) map.set(b.id, b);
    return map;
  }, [beats]);

  useEffect(() => {
    setTitleDraft(chapterTitle);
  }, [chapterId, chapterTitle]);

  const totalChars = useMemo(
    () => beats.reduce((sum, b) => sum + countNovelWords(b.content), 0),
    [beats]
  );
  const softSplit = getSoftSplitAdvisory(totalChars);

  const editor = useEditor(
    {
      extensions: [
        BeatDocument,
        BeatNode,
        StarterKit.configure({
          document: false,
          heading: false,
          blockquote: false,
          codeBlock: false,
          bulletList: false,
          orderedList: false,
          listItem: false,
          horizontalRule: false,
        }),
        BeatBoundaryGuardrail,
      ],
      content: buildBeatDocJson(beats),
      editorProps: {
        handlePaste(view, event) {
          const raw = event.clipboardData?.getData("text/plain");
          if (!raw) return false;
          const from = view.state.selection.from;
          const cleaned = processPaste(raw, (original) => {
            if (
              lastCleanDocSizeRef.current !== null &&
              view.state.doc.content.size === lastCleanDocSizeRef.current &&
              editorRef.current
            ) {
              lastCleanDocSizeRef.current = null;
              editorRef.current.commands.undo();
              return;
            }
            const to = from + cleaned.length;
            if (to > view.state.doc.content.size) return;
            if (view.state.doc.textBetween(from, to, "\n") !== cleaned) return;
            const tr = view.state.tr.insertText(original, from, to);
            view.dispatch(tr);
          });
          if (cleaned !== raw) {
            const tr = view.state.tr.insertText(cleaned);
            view.dispatch(tr);
            lastCleanDocSizeRef.current = view.state.doc.content.size;
            return true;
          }
          return false;
        },
        handleDOMEvents: {
          compositionstart() {
            imeQueueRef.current?.onCompositionStart();
            return false;
          },
          compositionend() {
            imeQueueRef.current?.onCompositionEnd();
            return false;
          },
        },
      },
      onUpdate({ editor: ed }) {
        const nextTexts = extractBeatTextsFromDoc(ed.state.doc);
        for (const [beatId, nextText] of Object.entries(nextTexts)) {
          if (beatId === "empty_placeholder") continue;
          const prevText = lastTextsRef.current[beatId];
          if (prevText !== undefined && prevText === nextText) continue;
          const beat = beatMapRef.current.get(beatId);
          if (prevText !== undefined && beat) {
            historyRef.current.push(beatId, {
              content: prevText,
              contentHash: beat.content_hash,
              timestamp: Date.now(),
            });
          }
          lastTextsRef.current[beatId] = nextText;
          onBeatTextChange(beatId, nextText, beat?.content_hash ?? "");
        }
      },
      onSelectionUpdate({ editor: ed }) {
        if (!onSelectionChange) return;
        const { from, to, empty } = ed.state.selection;
        if (empty || from === to) {
          onSelectionChange(null);
          return;
        }
        const text = ed.state.doc.textBetween(from, to, "\n").trim();
        if (!text) {
          onSelectionChange(null);
          return;
        }
        let beatId: string | null = null;
        let localStart: number | undefined;
        let localEnd: number | undefined;
        const $from = ed.state.doc.resolve(from);
        for (let d = $from.depth; d >= 0; d -= 1) {
          const node = $from.node(d);
          if (node.type.name === "beat") {
            const raw = node.attrs?.beat_id;
            beatId = typeof raw === "string" && raw !== "empty_placeholder" ? raw : null;
            if (beatId) {
              const beatStart = $from.start(d);
              const beatEnd = Math.min(to, $from.end(d));
              const before = ed.state.doc.textBetween(beatStart, from, "\n");
              const selectedRaw = ed.state.doc.textBetween(from, beatEnd, "\n");
              localStart = before.length;
              localEnd = before.length + selectedRaw.length;
            }
            break;
          }
        }
        const startCoords = ed.view.coordsAtPos(from);
        const endCoords = ed.view.coordsAtPos(to);
        const centerX = (startCoords.left + endCoords.left) / 2;
        onSelectionChange({
          text,
          beatId,
          localStart,
          localEnd,
          top: Math.max(56, startCoords.top - 48),
          left: Math.max(120, Math.min(window.innerWidth - 180, centerX)),
        });
      },
    },
    [chapterId]
  );

  editorRef.current = editor;

  useImperativeHandle(
    ref,
    () => ({
      insertAtCursor(text: string): boolean {
        const ed = editorRef.current;
        if (!ed || !text) return false;
        return ed.chain().focus().insertContent(text).run();
      },
    }),
    []
  );

  useEffect(() => {
    imeQueueRef.current = new ImeCommandQueue({
      getCurrentHash: (id) => beatMapRef.current.get(id)?.content_hash,
      isViewComposing: () => Boolean(editor?.view?.composing),
      onExecute: () => {},
      onStale: () => {},
    });
    return () => {
      imeQueueRef.current?.destroy();
    };
  }, [editor]);

  // Seed lastTextsRef whenever beats list for current chapter updates.
  useEffect(() => {
    const map: Record<string, string> = {};
    for (const b of beats) map[b.id] = b.content;
    lastTextsRef.current = map;
  }, [chapterId, beats]);

  // Sync structural changes (split/merge/add/empty chapter) or external content revisions (AI/restore).
  const beatSignature = beats.map((b) => b.id).join("|");
  const prevContentRevisionRef = useRef(contentRevision);
  useEffect(() => {
    if (!editor) return;
    if (beats.length === 0) {
      editor.commands.setContent(buildBeatDocJson([]), false);
      lastTextsRef.current = {};
      return;
    }
    const revisionChanged = prevContentRevisionRef.current !== contentRevision;
    prevContentRevisionRef.current = contentRevision;
    const currentTexts = extractBeatTextsFromDoc(editor.state.doc);
    const currentSig = Object.keys(currentTexts).join("|");
    if (currentSig !== beatSignature || revisionChanged) {
      editor.commands.setContent(buildBeatDocJson(beats), false);
    }
  }, [beatSignature, contentRevision, editor, beats]);

  // Scroll to anchored scene and pulse highlight when requested.
  useEffect(() => {
    if (!anchorBeatId) return;
    const el = document.querySelector(`[data-beat-id="${anchorBeatId}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("dcs-beat-highlight-pulse");
    // Force reflow so consecutive jumps to the same scene replay the animation.
    void (el as HTMLElement).offsetWidth;
    el.classList.add("dcs-beat-highlight-pulse");
    const timer = window.setTimeout(() => {
      el.classList.remove("dcs-beat-highlight-pulse");
    }, 1250);
    return () => {
      window.clearTimeout(timer);
      el.classList.remove("dcs-beat-highlight-pulse");
    };
  }, [anchorBeatId, beatSignature]);

  useEffect(() => {
    if (!popoverBeatId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPopoverBeatId(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (popoverRef.current?.contains(target)) return;
      setPopoverBeatId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [popoverBeatId]);

  const openBeatPopover = (beat: BeatRecord) => {
    setPopoverBeatId(beat.id);
    setMetaTitle(beat.title);
    setMetaIntent(beat.intent);
    setMetaContinuity(beat.continuity_mode);
    setMetaFlashback(beat.is_flashback);
  };

  const activeBeat = popoverBeatId
    ? beats.find((b) => b.id === popoverBeatId) ?? null
    : null;
  const activeBeatIdx = activeBeat
    ? beats.findIndex((b) => b.id === activeBeat.id)
    : -1;
  const nextBeat =
    activeBeatIdx >= 0 && activeBeatIdx + 1 < beats.length
      ? beats[activeBeatIdx + 1]!
      : null;

  return (
    <div
      style={{
        flex: 1,
        overflowY: "auto",
        background: "var(--bg-canvas)",
        position: "relative",
      }}
    >
      <div
        className="dcs-prose-canvas"
        data-indent={typography.textIndent ? "true" : "false"}
      >
        <input
          className="dcs-chapter-title-input"
          value={titleDraft}
          placeholder="输入章节标题"
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={() => {
            const trimmed = titleDraft.trim();
            if (trimmed && trimmed !== chapterTitle) {
              onChapterTitleChange(trimmed);
            } else {
              setTitleDraft(chapterTitle);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.currentTarget.blur();
            }
          }}
        />

        {softSplit.shouldShow && softSplit.message ? (
          <div
            style={{
              margin: "0 0 20px 14px",
              padding: "8px 12px",
              fontSize: 12,
              color: "var(--text-secondary)",
              background: "var(--semantic-amber-soft)",
              border: "1px solid var(--semantic-amber-border)",
              borderRadius: 8,
            }}
          >
            {softSplit.message}
          </div>
        ) : null}

        {/* Subtle scene anchors along the top hairline for hover/click management */}
        {beats.length > 0 ? (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 6,
              margin: "0 0 18px 14px",
            }}
          >
            {beats.map((b, idx) => (
              <button
                key={b.id}
                type="button"
                onClick={() => openBeatPopover(b)}
                title="点击编辑此场景设定、拆分或合并"
                style={{
                  border: "1px solid var(--border-subtle)",
                  background:
                    popoverBeatId === b.id
                      ? "var(--bg-active)"
                      : "transparent",
                  color: "var(--text-tertiary)",
                  borderRadius: 999,
                  fontSize: 11,
                  padding: "2px 9px",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>
                  {idx + 1}. {b.title || "未命名场景"}
                </span>
                {b.is_flashback ? <span>· 回忆</span> : null}
              </button>
            ))}
          </div>
        ) : null}

        <EditorContent editor={editor} />

        {activeBeat ? (
          <div
            ref={popoverRef}
            style={{
              position: "fixed",
              right: 28,
              bottom: 42,
              zIndex: 700,
              width: 300,
              background: "var(--bg-card)",
              border: "1px solid var(--border-default)",
              borderRadius: 12,
              boxShadow: "var(--shadow-popover)",
              padding: 14,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>场景设定</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPopoverBeatId(null)}
              >
                关闭
              </Button>
            </div>

            <div className="dcs-field">
              <label className="dcs-field__label">场景标题</label>
              <input
                className="dcs-input"
                value={metaTitle}
                onChange={(e) => setMetaTitle(e.target.value)}
              />
            </div>

            <div className="dcs-field">
              <label className="dcs-field__label">细纲意图</label>
              <textarea
                className="dcs-textarea"
                style={{ minHeight: 58 }}
                value={metaIntent}
                placeholder="这一场要推进什么？"
                onChange={(e) => setMetaIntent(e.target.value)}
              />
            </div>

            <div className="dcs-field">
              <label className="dcs-field__label">承接方式</label>
              <select
                className="dcs-select"
                value={metaContinuity}
                onChange={(e) =>
                  setMetaContinuity(e.target.value as SceneContinuity)
                }
              >
                {(
                  Object.keys(SCENE_CONTINUITY_LABELS) as SceneContinuity[]
                ).map((mode) => (
                  <option key={mode} value={mode}>
                    {SCENE_CONTINUITY_LABELS[mode]}
                  </option>
                ))}
              </select>
            </div>

            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                fontSize: 12,
                color: "var(--text-secondary)",
                marginBottom: 12,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={metaFlashback}
                onChange={(e) => setMetaFlashback(e.target.checked)}
              />
              标记为回忆 / 倒叙场景
            </label>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  onUpdateBeatMeta(activeBeat.id, {
                    title: metaTitle,
                    intent: metaIntent,
                    continuity_mode: metaContinuity,
                    is_flashback: metaFlashback,
                  });
                  setPopoverBeatId(null);
                }}
              >
                保存
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const len = Array.from(activeBeat.content).length;
                  onSplitBeat(activeBeat.id, Math.floor(len / 2));
                  setPopoverBeatId(null);
                }}
              >
                拆分场景
              </Button>
              {nextBeat ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onMergeWithNext(activeBeat.id, nextBeat.id);
                    setPopoverBeatId(null);
                  }}
                >
                  与下一场合并
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
  }
);
