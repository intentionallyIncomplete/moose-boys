/* Applies the saved theme before first paint so there is no flash of the default theme.
 * Keep the ids in sync with THEMES in src/lib/themes.ts. External file so the CSP can stay
 * script-src 'self' (no inline script). */
(function () {
  try {
    var theme = localStorage.getItem("moose-boys-theme");
    if (theme === "light" || theme === "dark") {
      document.documentElement.dataset.theme = theme;
    }
  } catch {
    /* storage unavailable: default theme applies */
  }
})();
