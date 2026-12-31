/**
 * Theme registry — the single source of truth for themes.
 *
 * To add a theme: add one entry to THEMES below, then run `pnpm run themes`
 * (apps/web's dev/build/test scripts run it automatically). The generator writes:
 *   - src/styles/_palettes.scss  (one [data-theme="<id>"] block per theme)
 *   - public/theme-init.js       (pre-paint theme restore, allowed ids)
 *
 * Colours are CSS custom properties consumed everywhere in the app, including the
 * Video.js skin mapping in styles/_room.scss.
 */
export const THEMES = [
  {
    id: "dark",
    label: "Dark",
    colorScheme: "dark",
    palette: {
      "--bg": "#101216",
      "--panel": "#181b22",
      "--panel-2": "#20242e",
      "--border": "#2c313d",
      "--text": "#e7eaf0",
      "--muted": "#9aa3b2",
      "--accent": "#ff8b3d",
      "--on-accent": "#14100a",
      "--accent-2": "#6b8cff",
      "--danger": "#ff5d6c",
      "--on-danger": "#1a0508",
      "--current-item-bg": "rgba(255, 139, 61, 0.12)",
      "--backdrop": "rgba(0, 0, 0, 0.6)",
      "--shadow-dialog": "0 20px 50px rgba(0, 0, 0, 0.5)"
    }
  },
  {
    id: "light",
    label: "Light",
    colorScheme: "light",
    palette: {
      "--bg": "#f4f6f9",
      "--panel": "#ffffff",
      "--panel-2": "#eceff4",
      "--border": "#d5dae3",
      "--text": "#161a21",
      "--muted": "#5b6474",
      "--accent": "#c2570f",
      "--on-accent": "#ffffff",
      "--accent-2": "#2f5bd3",
      "--danger": "#c62839",
      "--on-danger": "#ffffff",
      "--current-item-bg": "rgba(194, 87, 15, 0.1)",
      "--backdrop": "rgba(15, 18, 25, 0.45)",
      "--shadow-dialog": "0 20px 50px rgba(15, 18, 25, 0.25)"
    }
  }
] as const;

export interface ThemeDefinition {
  readonly id: string;
  readonly label: string;
  readonly colorScheme: "dark" | "light";
  readonly palette: Readonly<Record<string, string>>;
}

export type ThemeId = (typeof THEMES)[number]["id"];
export const DEFAULT_THEME: ThemeId = "dark";
export const THEME_STORAGE_KEY = "moose-boys-theme";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((theme) => theme.id === value);
}
