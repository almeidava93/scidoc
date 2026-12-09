import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "katex/dist/katex.min.css";
import "./styles.css";
import { applyTheme } from "./shell/preferences.ts";

// Apply the saved theme before the first paint, so a dark theme never flashes light.
applyTheme();

const root = document.getElementById("root");
if (!root) {
  throw new Error("SciDoc's editor root is missing.");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
