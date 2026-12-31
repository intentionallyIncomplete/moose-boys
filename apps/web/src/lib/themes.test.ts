import { describe, expect, it } from "vitest";
import { DEFAULT_THEME, THEMES, isThemeId } from "./themes";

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
});
