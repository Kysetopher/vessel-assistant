import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { followSystemTheme } from "@chris/tokens/runtime";
import { App } from "./App";
import { call } from "./api";

// Glass: the window is glasshost's (a transparent GTK 4 window), so the layers of the elevation ladder are see-through.
if ((window as unknown as { __GLASSHOST__?: boolean }).__GLASSHOST__) document.documentElement.setAttribute("data-glass", "");

// Follow the desktop-wide theme (`ui-theme`), and the owner's own colour edits.
followSystemTheme(
  () => call<string>("system_theme"),
  3000,
  () => call<Record<string, string>>("theme_overrides_get"),
);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
