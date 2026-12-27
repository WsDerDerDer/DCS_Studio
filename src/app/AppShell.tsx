import { useCallback, useEffect, useState } from "react";
import { ToastStack } from "../design-system/components";
import { ThemeProvider } from "../design-system/hooks/useTheme";
import { BiblePage } from "../features/bible/BiblePage";
import { ExportPage } from "../features/export/ExportPage";
import { ForeshadowingPage } from "../features/foreshadowing/ForeshadowingPage";
import { LibraryPage } from "../features/library/LibraryPage";
import { OutlinePage } from "../features/outline/OutlinePage";
import {
  SettingsPage,
  type SettingsTabId,
} from "../features/settings/SettingsPage";
import { VaultPage } from "../features/vault/VaultPage";
import { WritePage } from "../features/workspace/WritePage";
import { useToastStore } from "../stores/useToastStore";
import { useWorkspaceStore } from "../stores/useWorkspaceStore";
import { checkForAppUpdate } from "../utils/updater";
import { BookStudioLayout } from "./BookStudioLayout";
import { CommandPalette } from "./CommandPalette";
import { ErrorBoundary } from "./ErrorBoundary";
import { type AppRoute, type BookSection } from "./router";

function AppShellInner() {
  const [route, setRoute] = useState<AppRoute>({ name: "library" });
  const [prevRoute, setPrevRoute] = useState<AppRoute>({ name: "library" });

  const toasts = useToastStore((s) => s.toasts);
  const dismissToast = useToastStore((s) => s.dismissToast);
  const pauseToast = useToastStore((s) => s.pauseToast);
  const resumeToast = useToastStore((s) => s.resumeToast);
  const commandPaletteOpen = useWorkspaceStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useWorkspaceStore((s) => s.setCommandPaletteOpen);
  const toggleZenMode = useWorkspaceStore((s) => s.toggleZenMode);
  const setInspectorOpen = useWorkspaceStore((s) => s.setInspectorOpen);
  const setInspectorTab = useWorkspaceStore((s) => s.setInspectorTab);
  const setActiveProject = useWorkspaceStore((s) => s.setActiveProject);
  const setActiveChapter = useWorkspaceStore((s) => s.setActiveChapter);
  const setAnchorBeat = useWorkspaceStore((s) => s.setAnchorBeat);
  const setHasAvailableUpdate = useWorkspaceStore((s) => s.setHasAvailableUpdate);

  const navigate = useCallback(
    (next: AppRoute) => {
      setPrevRoute(route);
      setRoute(next);
      if (next.name === "book") {
        setActiveProject(next.bookId);
      } else if (next.name === "library") {
        setActiveProject(null);
      }
    },
    [route, setActiveProject]
  );

  const openInWrite = useCallback(
    (bookId: string, chapterId: string, beatId?: string) => {
      setActiveProject(bookId);
      setActiveChapter(chapterId);
      setAnchorBeat(beatId ?? null);
      setPrevRoute(route);
      setRoute({ name: "book", bookId, section: "write" });
    },
    [route, setActiveProject, setActiveChapter, setAnchorBeat]
  );

  // Global shortcuts: Ctrl/⌘+K (palette), Ctrl/⌘+, (settings), Ctrl/⌘+. (zen), Ctrl/⌘+Shift+R (vault inspector in write)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "k") {
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
      } else if (key === ",") {
        e.preventDefault();
        navigate({ name: "settings", tab: "appearance" });
      } else if (key === ".") {
        e.preventDefault();
        toggleZenMode();
      } else if (e.shiftKey && key === "r") {
        if (route.name === "book" && route.section === "write") {
          e.preventDefault();
          setInspectorOpen(true);
          setInspectorTab("vault");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    commandPaletteOpen,
    setCommandPaletteOpen,
    navigate,
    toggleZenMode,
    route,
    setInspectorOpen,
    setInspectorTab,
  ]);

  // Silent background update check 5 seconds after launch.
  useEffect(() => {
    const timer = setTimeout(() => {
      void checkForAppUpdate({ silent: true })
        .then((res) => {
          if (res.state.phase === "available") {
            setHasAvailableUpdate(true);
          }
        })
        .catch(() => {
          // Silent background check never interrupts writing.
        });
    }, 5000);
    return () => clearTimeout(timer);
  }, [setHasAvailableUpdate]);

  const activeBookId = route.name === "book" ? route.bookId : null;

  return (
    <div
      style={{
        height: "100%",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "var(--bg-canvas)",
      }}
    >
      {route.name === "library" ? (
        <LibraryPage
          onOpenBook={(bookId) =>
            navigate({ name: "book", bookId, section: "write" })
          }
          onOpenSettings={(tab) =>
            navigate({
              name: "settings",
              tab: (tab as SettingsTabId) || "appearance",
            })
          }
          onOpenVault={() => navigate({ name: "vault" })}
        />
      ) : null}

      {route.name === "vault" ? (
        <VaultPage onBackToLibrary={() => navigate({ name: "library" })} />
      ) : null}

      {route.name === "settings" ? (
        <SettingsPage
          activeTab={route.tab}
          onSelectTab={(tab) => setRoute({ name: "settings", tab })}
          onBack={() =>
            setRoute(
              prevRoute.name === "settings" ? { name: "library" } : prevRoute
            )
          }
        />
      ) : null}

      {route.name === "book" ? (
        <BookStudioLayout
          bookId={route.bookId}
          section={route.section}
          onBackToLibrary={() => navigate({ name: "library" })}
          onChangeSection={(section: BookSection) =>
            setRoute({ name: "book", bookId: route.bookId, section })
          }
          onOpenSettings={() =>
            navigate({ name: "settings", tab: "appearance" })
          }
        >
          {route.section === "write" ? (
            <WritePage bookId={route.bookId} />
          ) : route.section === "outline" ? (
            <OutlinePage
              bookId={route.bookId}
              onOpenInWrite={(chapterId, beatId) =>
                openInWrite(route.bookId, chapterId, beatId)
              }
            />
          ) : route.section === "bible" ? (
            <BiblePage
              bookId={route.bookId}
              onOpenInWrite={(chapterId, beatId) =>
                openInWrite(route.bookId, chapterId, beatId)
              }
            />
          ) : route.section === "vault" ? (
            <VaultPage bookId={route.bookId} />
          ) : route.section === "tracking" ? (
            <ForeshadowingPage
              bookId={route.bookId}
              onOpenInWrite={(chapterId, beatId) =>
                openInWrite(route.bookId, chapterId, beatId)
              }
            />
          ) : (
            <ExportPage bookId={route.bookId} />
          )}
        </BookStudioLayout>
      ) : null}

      <CommandPalette
        open={commandPaletteOpen}
        activeBookId={activeBookId}
        activeSection={route.name === "book" ? route.section : undefined}
        onClose={() => setCommandPaletteOpen(false)}
        onNavigate={navigate}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={dismissToast}
        onPause={pauseToast}
        onResume={resumeToast}
      />
    </div>
  );
}

export function AppShell() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <AppShellInner />
      </ThemeProvider>
    </ErrorBoundary>
  );
}
