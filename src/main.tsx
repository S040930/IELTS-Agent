import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { I18nProvider } from "./i18n/index.js";
import "./styles/index.css";

const root = document.getElementById("root");
if (!root) throw new Error("The app root element is missing.");

createRoot(root).render(<I18nProvider><App /></I18nProvider>);

