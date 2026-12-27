import { useCallback, useEffect, useState } from "react";
import { Button, InsetGroupCard, InsetRow } from "../../design-system/components";
import type { ChapterRecord, ProjectRecord } from "../../services/ipc/types";
import {
  listChapters,
  listProjects,
  restoreChapter,
  restoreProject,
} from "../../services/ipc/workspace";
import { useToastStore } from "../../stores/useToastStore";

export function DataTrashTab() {
  const pushToast = useToastStore((s) => s.pushToast);
  const [deletedProjects, setDeletedProjects] = useState<ProjectRecord[]>([]);
  const [deletedChapters, setDeletedChapters] = useState<ChapterRecord[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const loadTrash = useCallback(async () => {
    try {
      const allProjects = await listProjects(true);
      setDeletedProjects(allProjects.filter((p) => p.deleted_at !== null));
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
    </div>
  );
}
