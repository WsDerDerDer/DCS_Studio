import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type ThemePreference = "system" | "light" | "paper" | "dark";
export type EditorFontFamily = "serif" | "sans";
export type EditorFontSize = 16 | 17 | 18 | 20;
export type EditorMeasure = 680 | 700 | 740;

export interface TypographyPreferences {
  fontFamily: EditorFontFamily;
  fontSize: EditorFontSize;
  lineHeight: number;
  measure: EditorMeasure;
  textIndent: boolean;
}

const THEME_STORAGE_KEY = "dcs-theme";
const PAPER_STORAGE_KEY = "dcs-paper";
const TYPOGRAPHY_STORAGE_KEY = "dcs-typography";

export const DEFAULT_TYPOGRAPHY: TypographyPreferences = {
  fontFamily: "serif",
  fontSize: 18,
  lineHeight: 1.85,
  measure: 700,
  textIndent: true,
};

function readStoredTheme(): ThemePreference {
  if (typeof localStorage === "undefined") return "system";
  const raw = localStorage.getItem(THEME_STORAGE_KEY);
  const paper = localStorage.getItem(PAPER_STORAGE_KEY) === "true";
  if (raw === "dark" || raw === "paper") return raw;
  if (raw === "light") return paper ? "paper" : "light";
  return "system";
}

function readStoredTypography(): TypographyPreferences {
  if (typeof localStorage === "undefined") return DEFAULT_TYPOGRAPHY;
  try {
    const raw = localStorage.getItem(TYPOGRAPHY_STORAGE_KEY);
    if (!raw) return DEFAULT_TYPOGRAPHY;
    const parsed = JSON.parse(raw) as Partial<TypographyPreferences>;
    const fontFamily: EditorFontFamily =
      parsed.fontFamily === "sans" ? "sans" : "serif";
    const fontSize: EditorFontSize =
      parsed.fontSize === 16 ||
      parsed.fontSize === 17 ||
      parsed.fontSize === 18 ||
      parsed.fontSize === 20
        ? parsed.fontSize
        : 18;
    const lineHeight =
      typeof parsed.lineHeight === "number" &&
      parsed.lineHeight >= 1.8 &&
      parsed.lineHeight <= 1.95
        ? parsed.lineHeight
        : 1.85;
    const measure: EditorMeasure =
      parsed.measure === 680 || parsed.measure === 700 || parsed.measure === 740
        ? parsed.measure
        : 700;
    const textIndent =
      typeof parsed.textIndent === "boolean" ? parsed.textIndent : true;
    return { fontFamily, fontSize, lineHeight, measure, textIndent };
  } catch {
    return DEFAULT_TYPOGRAPHY;
  }
}

function resolveTheme(pref: ThemePreference): "light" | "paper" | "dark" {
  if (pref !== "system") return pref;
  if (
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function applyThemeToDom(pref: ThemePreference): void {
  if (typeof document === "undefined") return;
  const resolved = resolveTheme(pref);
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.setAttribute(
    "data-paper",
    pref === "paper" ? "true" : "false"
  );
}

function applyTypographyToDom(typo: TypographyPreferences): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement.style;
  root.setProperty(
    "--editor-font-family",
    typo.fontFamily === "sans"
      ? "var(--font-editor-sans)"
      : "var(--font-editor-serif)"
  );
  root.setProperty("--editor-font-size", `${typo.fontSize}px`);
  root.setProperty("--editor-line-height", String(typo.lineHeight));
  root.setProperty("--editor-measure", `${typo.measure}px`);
  root.setProperty("--editor-text-indent", typo.textIndent ? "2em" : "0");
}

interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: "light" | "paper" | "dark";
  setTheme: (next: ThemePreference) => void;
  typography: TypographyPreferences;
  updateTypography: (patch: Partial<TypographyPreferences>) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>(readStoredTheme);
  const [typography, setTypography] =
    useState<TypographyPreferences>(readStoredTypography);
  const [systemDarkTick, setSystemDarkTick] = useState(0);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    try {
      localStorage.setItem(
        THEME_STORAGE_KEY,
        next === "paper" ? "light" : next
      );
      localStorage.setItem(PAPER_STORAGE_KEY, next === "paper" ? "true" : "false");
    } catch {
      // Ignore storage quota errors in restricted environments.
    }
    applyThemeToDom(next);
  }, []);

  const updateTypography = useCallback(
    (patch: Partial<TypographyPreferences>) => {
      setTypography((prev) => {
        const next = { ...prev, ...patch };
        try {
          localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors.
        }
        applyTypographyToDom(next);
        return next;
      });
    },
    []
  );

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme, systemDarkTick]);

  useEffect(() => {
    applyTypographyToDom(typography);
  }, [typography]);

  useEffect(() => {
    if (theme !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => setSystemDarkTick((n) => n + 1);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, [theme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      resolvedTheme: resolveTheme(theme),
      setTheme,
      typography,
      updateTypography,
    }),
    [theme, setTheme, typography, updateTypography]
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }
  return ctx;
}
