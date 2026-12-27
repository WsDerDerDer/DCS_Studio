import { create } from "zustand";

export type SaveIndicatorState = "dirty" | "saving" | "saved" | "error";
export type AiInvolvement = "minimal" | "balanced" | "active";
export type InspectorTab = "ai" | "consistency" | "vault";

interface WorkspaceState {
  activeProjectId: string | null;
  activeChapterId: string | null;
  anchorBeatId: string | null;
  sidebarCollapsed: boolean;
  zenMode: boolean;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  focusedVaultNoteId: string | null;
  saveStatus: SaveIndicatorState;
  hasAvailableUpdate: boolean;
  pasteAutoClean: boolean;
  aiInvolvement: AiInvolvement;
  dailyWordGoal: number;
  commandPaletteOpen: boolean;

  setActiveProject: (projectId: string | null) => void;
  setActiveChapter: (chapterId: string | null) => void;
  setAnchorBeat: (beatId: string | null) => void;
  toggleSidebar: () => void;
  toggleZenMode: () => void;
  setZenMode: (value: boolean) => void;
  toggleInspector: () => void;
  setInspectorOpen: (value: boolean) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setFocusedVaultNoteId: (noteId: string | null) => void;
  openVaultNoteInInspector: (noteId: string) => void;
  setSaveStatus: (status: SaveIndicatorState) => void;
  setHasAvailableUpdate: (available: boolean) => void;
  setPasteAutoClean: (enabled: boolean) => void;
  setAiInvolvement: (level: AiInvolvement) => void;
  setDailyWordGoal: (goal: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
}

function readBoolPref(key: string, fallback: boolean): boolean {
  if (typeof localStorage === "undefined") return fallback;
  const raw = localStorage.getItem(key);
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

function readNumberPref(key: string, fallback: number): number {
  if (typeof localStorage === "undefined") return fallback;
  const num = Number(localStorage.getItem(key));
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function readAiInvolvementPref(fallback: AiInvolvement = "balanced"): AiInvolvement {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem("dcs-ai-intervention");
    if (raw === "minimal" || raw === "balanced" || raw === "active") {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return fallback;
}

export const useWorkspaceStore = create<WorkspaceState>((set) => ({
  activeProjectId: null,
  activeChapterId: null,
  anchorBeatId: null,
  sidebarCollapsed: false,
  zenMode: false,
  inspectorOpen: false,
  inspectorTab: "ai",
  focusedVaultNoteId: null,
  saveStatus: "saved",
  hasAvailableUpdate: false,
  pasteAutoClean: readBoolPref("dcs-paste-clean", true),
  aiInvolvement: readAiInvolvementPref("balanced"),
  dailyWordGoal: readNumberPref("dcs-daily-goal", 4000),
  commandPaletteOpen: false,

  setActiveProject: (activeProjectId) => set({ activeProjectId }),
  setActiveChapter: (activeChapterId) => set({ activeChapterId }),
  setAnchorBeat: (anchorBeatId) => set({ anchorBeatId }),
  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode })),
  setZenMode: (zenMode) => set({ zenMode }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setInspectorTab: (inspectorTab) => set({ inspectorTab }),
  setFocusedVaultNoteId: (focusedVaultNoteId) => set({ focusedVaultNoteId }),
  openVaultNoteInInspector: (noteId) =>
    set({
      inspectorOpen: true,
      inspectorTab: "vault",
      focusedVaultNoteId: noteId,
    }),
  setSaveStatus: (saveStatus) => set({ saveStatus }),
  setHasAvailableUpdate: (hasAvailableUpdate) => set({ hasAvailableUpdate }),
  setPasteAutoClean: (pasteAutoClean) => {
    try {
      localStorage.setItem("dcs-paste-clean", String(pasteAutoClean));
    } catch {
      // Ignore storage errors.
    }
    set({ pasteAutoClean });
  },
  setAiInvolvement: (aiInvolvement) => set({ aiInvolvement }),
  setDailyWordGoal: (dailyWordGoal) => {
    const safe = Math.max(500, Math.round(dailyWordGoal));
    try {
      localStorage.setItem("dcs-daily-goal", String(safe));
    } catch {
      // Ignore storage errors.
    }
    set({ dailyWordGoal: safe });
  },
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
}));
