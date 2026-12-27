import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./design-system/tokens.css";
import "./design-system/base.css";
import "./design-system/typography.css";
import { AppShell } from "./app/AppShell";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Missing #root mount node");
}

createRoot(rootEl).render(
  <StrictMode>
    <AppShell />
  </StrictMode>
);
