import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, THEMES, isThemeId } from "./themes";
import { readFileSync } from "node:fs";

const palettesScss = readFileSync(new URL("../styles/_palettes.scss", import.meta.url), "utf8");

describe("theme registry", () => {
  it("has unique ids and a default that is registered", () => {
    const ids = THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(DEFAULT_THEME);
  });

  it("isThemeId accepts only registered theme ids", () => {
    expect(isThemeId("dark")).toBe(true);
    expect(isThemeId("light")).toBe(true);
    expect(isThemeId("neon")).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
  });

  it("every theme defines the same palette variables and a colour scheme", () => {
    const reference = Object.keys(THEMES[0]!.palette).sort();
    for (const theme of THEMES) {
      expect(Object.keys(theme.palette).sort()).toEqual(reference);
      expect(["dark", "light"]).toContain(theme.colorScheme);
    }
  });

  it("generated _palettes.scss matches themes.ts (run `pnpm run themes`)", () => {
    for (const theme of THEMES) {
      expect(palettesScss).toContain(`[data-theme="${theme.id}"]`);
      expect(palettesScss).toContain(`color-scheme: ${theme.colorScheme};`);
      for (const [name, value] of Object.entries(theme.palette)) {
        expect(palettesScss).toContain(`${name}: ${value};`);
      }
    }
  });
});
