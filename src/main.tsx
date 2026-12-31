import React from "react";
import ReactDOM from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
// Geist (SIL OFL 1.1) empacotada: o app funciona sem internet.
import "@fontsource/geist-sans/400.css";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-sans/700.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
// Gabarito (SIL OFL 1.1): títulos.
import "@fontsource/gabarito/600.css";
import "@fontsource/gabarito/700.css";
import "./styles.css";
import "./styles/sidebar.css";
import "./styles/tasks.css";
import "./styles/task.css";
import "./styles/browser.css";
import "./styles/terminal.css";
import "./styles/chat-summary.css";
import "./styles/pdd.css";
import "./styles/palette.css";
import "./styles/new-task.css";
import "./styles/inbox.css";
import "./styles/opinion.css";
import "./styles/lists.css";
import "./styles/cards.css";
import "./styles/mrs.css";
import "./styles/automations.css";
import "./styles/settings.css";
import "./styles/review.css";
import App from "./App";
import { installLogging } from "./lib/diagnostics";
import { bootTheme } from "./lib/theme";
import { installTooltips } from "./lib/tooltip";

bootTheme();
installLogging();
installTooltips();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
