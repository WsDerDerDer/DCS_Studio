import type { SettingsTabId } from "../features/settings/SettingsPage";

export type BookSection =
  | "write"
  | "outline"
  | "bible"
  | "vault"
  | "tracking"
  | "export";

export type AppRoute =
  | { name: "library" }
  | { name: "vault" }
  | { name: "book"; bookId: string; section: BookSection }
  | { name: "settings"; tab: SettingsTabId };

export function parseRoute(path: string): AppRoute {
  const clean = path.trim() || "/library";
  if (clean === "/vault" || clean.startsWith("/vault/")) {
    return { name: "vault" };
  }
  if (clean.startsWith("/settings")) {
    const seg = clean.split("/")[2] as SettingsTabId | undefined;
    const valid: SettingsTabId[] = [
      "appearance",
      "models",
      "habits",
      "trash",
      "updates",
    ];
    return {
      name: "settings",
      tab: seg && valid.includes(seg) ? seg : "appearance",
    };
  }
  const bookMatch = clean.match(
    /^\/books\/([^/]+)\/(write|outline|bible|vault|tracking|export)$/
  );
  if (bookMatch) {
    return {
      name: "book",
      bookId: bookMatch[1]!,
      section: bookMatch[2]! as BookSection,
    };
  }
  return { name: "library" };
}

export function formatRoute(route: AppRoute): string {
  if (route.name === "library") return "/library";
  if (route.name === "vault") return "/vault";
  if (route.name === "settings") return `/settings/${route.tab}`;
  return `/books/${route.bookId}/${route.section}`;
}
