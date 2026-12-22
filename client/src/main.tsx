import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "@fontsource-variable/ibm-plex-sans/wght.css";
import "@fontsource-variable/ibm-plex-sans/wght-italic.css";
import "@fontsource-variable/stix-two-text/wght.css";
import "@fontsource-variable/stix-two-text/wght-italic.css";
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
