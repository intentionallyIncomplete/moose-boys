import { DEFAULT_THEME, THEME_STORAGE_KEY, isThemeId, type ThemeId } from "./themes";

function readStoredTheme(): ThemeId {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeId(stored) ? stored : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export const theme = $state<{ id: ThemeId }>({ id: readStoredTheme() });

/** Switch the active theme: set the <html data-theme> attribute and remember the choice. */
export function applyTheme(id: ThemeId): void {
  theme.id = id;
  document.documentElement.dataset.theme = id;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, id);
  } catch {
    // Storage blocked (private mode): the theme still applies for this page view.
  }
}

/** Apply the stored theme on load and follow changes made in other tabs. */
export function initTheme(): void {
  document.documentElement.dataset.theme = theme.id;
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_STORAGE_KEY && isThemeId(event.newValue)) {
      theme.id = event.newValue;
      document.documentElement.dataset.theme = event.newValue;
    }
  });
}
