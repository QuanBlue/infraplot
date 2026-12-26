import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import "./index.css";
import { applyTheme } from "./lib/store";
import { Landing } from "./pages/Landing";

applyTheme();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <MemoryRouter>
      <Landing staticSite />
    </MemoryRouter>
  </StrictMode>,
);
