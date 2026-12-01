export type ThemeMode = "system" | "light" | "dark";
export const themeKey = "ielts-theme";
export const darkThemeQuery = "(prefers-color-scheme: dark)";

export function readThemeMode(): ThemeMode {
  let stored: string | null = null;
  try { stored = localStorage.getItem(themeKey); } catch { /* Follow the system preference. */ }
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function isDarkTheme(mode: ThemeMode) {
  return mode === "dark" || (mode === "system" && window.matchMedia(darkThemeQuery).matches);
}

export function applyTheme(mode: ThemeMode) {
  const dark = isDarkTheme(mode);
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0a0d13" : "#eaeef6");
  return dark;
}

// The classic script in index.html applies the preference before React loads.
if (document.currentScript) applyTheme(readThemeMode());
