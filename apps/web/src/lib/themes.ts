/** Theme registry. Add an entry here and a matching [data-theme] block in styles/_themes.scss. */
export const THEMES = [
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" }
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];
export const DEFAULT_THEME: ThemeId = "dark";
export const THEME_STORAGE_KEY = "moose-boys-theme";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((theme) => theme.id === value);
}
