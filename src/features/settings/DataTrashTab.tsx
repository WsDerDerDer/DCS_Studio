import { useCallback, useEffect, useState } from "react";
import { Button, InsetGroupCard, InsetRow } from "../../design-system/components";
import type {
  ChapterRecord,
  ProjectRecord,
  ResearchNoteRecord,
} from "../../services/ipc/types";
import {
  hardDeleteResearchNote,
  listChapters,
  listProjects,
  listTrashedResearchNotes,
  restoreChapter,
  restoreProject,
  restoreResearchNote,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";

export function DataTrashTab() {
  const pushToast = useToastStore((s) => s.pushToast);
  const [deletedProjects, setDeletedProjects] = useState<ProjectRecord[]>([]);
  const [deletedChapters, setDeletedChapters] = useState<ChapterRecord[]>([]);
  const [deletedNotes, setDeletedNotes] = useState<ResearchNoteRecord[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    try {
      const [allProjects, trashedNotes] = await Promise.all([
        listProjects(true),
        listTrashedResearchNotes(null),
      ]);
      setDeletedProjects(allProjects.filter((p) => p.deleted_at !== null));
      setDeletedNotes(trashedNotes);
      const allChapters: ChapterRecord[] = [];
      for (const proj of allProjects) {
        const chs = await listChapters(proj.id, true);
        for (const ch of chs) {
          if (ch.deleted_at !== null) allChapters.push(ch);
        }
      }
      setDeletedChapters(allChapters);
    } catch (err) {
      pushToast(`读取回收站失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const handleRestoreProject = (project: ProjectRecord) => {
    if (restoringId) return;
    setRestoringId(project.id);
    void restoreProject(project.id)
      .then(() => {
        pushToast(`已恢复《${project.title}》`);
        return loadTrash();
      })
      .catch((err) => {
        pushToast(
          `恢复作品失败：${err instanceof Error ? err.message : String(err)}`
        );
      })
      .finally(() => {
        setRestoringId(null);
      });
  };

  const handleRestoreChapter = (chapter: ChapterRecord) => {
    if (restoringId) return;
    setRestoringId(chapter.id);
    void restoreChapter(chapter.id)
      .then(() => {
        pushToast(`已恢复「${chapter.title}」`);
        return loadTrash();
      })
      .catch((err) => {
        pushToast(
          `恢复章节失败：${err instanceof Error ? err.message : String(err)}`
        );
      })
      .finally(() => {
        setRestoringId(null);
      });
  };

  const handleRestoreNote = (note: ResearchNoteRecord) => {
    if (restoringId || deletingNoteId) return;
    setRestoringId(note.id);
    void restoreResearchNote(note.id)
      .then(() => {
        pushToast(`已恢复资料「${note.title}」`);
        return loadTrash();
      })
      .catch((err) => {
        pushToast(
          `恢复资料失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: "error" }
        );
      })
      .finally(() => {
        setRestoringId(null);
      });
  };

  const handleHardDeleteNote = (note: ResearchNoteRecord) => {
    if (restoringId || deletingNoteId) return;
    setDeletingNoteId(note.id);
    void hardDeleteResearchNote(note.id)
      .then(() => {
        pushToast(`已彻底删除资料「${note.title}」`);
        return loadTrash();
      })
      .catch((err) => {
        pushToast(
          `彻底删除资料失败：${err instanceof Error ? err.message : String(err)}`,
          { tone: "error" }
        );
      })
      .finally(() => {
        setDeletingNoteId(null);
      });
  };

  return (
    <div>
      <InsetGroupCard title="已删除的作品">
        {deletedProjects.length === 0 ? (
          <InsetRow label="暂无已删除作品">
            <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>—</span>
          </InsetRow>
        ) : (
          deletedProjects.map((p) => (
            <InsetRow
              key={p.id}
              label={p.title}
              description={`${p.genre} · ${p.word_count.toLocaleString()} 字`}
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={restoringId === p.id}
                onClick={() => handleRestoreProject(p)}
              >
                {restoringId === p.id ? "恢复中…" : "恢复作品"}
              </Button>
            </InsetRow>
          ))
        )}
      </InsetGroupCard>

      <InsetGroupCard title="已删除的章节">
        {deletedChapters.length === 0 ? (
          <InsetRow label="暂无已删除章节">
            <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>—</span>
          </InsetRow>
        ) : (
          deletedChapters.map((c) => (
            <InsetRow
              key={c.id}
              label={c.title}
              description={`${c.volume_name} · ${c.word_count.toLocaleString()} 字`}
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={restoringId === c.id}
                onClick={() => handleRestoreChapter(c)}
              >
                {restoringId === c.id ? "恢复中…" : "恢复章节"}
              </Button>
            </InsetRow>
          ))
        )}
      </InsetGroupCard>

      <InsetGroupCard title="已删除的资料">
        {deletedNotes.length === 0 ? (
          <InsetRow label="暂无已删除资料">
            <span style={{ fontSize: 12, color: "var(--text-tertiary)" }}>—</span>
          </InsetRow>
        ) : (
          deletedNotes.map((n) => (
            <InsetRow
              key={n.id}
              label={n.title}
              description={`${n.scope === "GLOBAL" ? "全书库通用" : "本书资料"} · ${n.source_kind === "AI_DRAFT" ? "AI 草稿" : n.source_kind === "WEB_FETCH" ? "网页来源" : "手写笔记"}`}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={restoringId === n.id || deletingNoteId === n.id}
                  onClick={() => handleRestoreNote(n)}
                >
                  {restoringId === n.id ? "恢复中…" : "恢复"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  style={{ color: "var(--semantic-red)" }}
                  disabled={restoringId === n.id || deletingNoteId === n.id}
                  onClick={() => handleHardDeleteNote(n)}
                >
                  {deletingNoteId === n.id ? "删除中…" : "彻底删除"}
                </Button>
              </div>
            </InsetRow>
          ))
        )}
      </InsetGroupCard>
    </div>
  );
}
