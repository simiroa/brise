import { afterEach, describe, expect, it } from "vitest";
import { ensureLocale } from "../../i18n/locales";
import { useSettingsStore } from "../../stores/settings";
import {
  VERB_CATALOG,
  resolveVerb,
  verbById,
  verbByKindAndMode,
  verbCheckLabel,
  verbHistoryLabel,
  verbPreviewLabel,
  verbResultField,
  verbSupportsAiProfile,
} from "./verbCatalog";

const EXPECTED_IDS = [
  "summarize",
  "rewrite",
  "tidy",
  "move",
  "meta",
  "wiki_add",
  "wiki_update",
  "wiki_rewrite",
  "lint",
  "report",
] as const;

afterEach(() => {
  useSettingsStore.setState({ uiLang: "en" });
});

describe("verbCatalog", () => {
  it("contains all 10 unique verb entries", () => {
    expect(VERB_CATALOG.map((v) => v.id)).toEqual(EXPECTED_IDS);
    for (const id of EXPECTED_IDS) {
      expect(verbById(id)?.id).toBe(id);
    }
  });

  it("resolves kinds, legacy aliases, and wiki modes consistently", () => {
    expect(verbByKindAndMode("tidy")?.id).toBe("tidy");
    expect(verbByKindAndMode("classify")?.id).toBe("tidy");
    expect(verbByKindAndMode("lint")?.id).toBe("lint");
    expect(verbByKindAndMode("check")?.id).toBe("lint");
    expect(verbByKindAndMode("wiki")?.id).toBe("wiki_update");
    expect(verbByKindAndMode("wiki", "add")?.id).toBe("wiki_add");
    expect(verbByKindAndMode("wiki", "update")?.id).toBe("wiki_update");
    expect(verbByKindAndMode("wiki", "rewrite")?.id).toBe("wiki_rewrite");

    expect(resolveVerb("wiki", { wiki_mode: "add" })?.id).toBe("wiki_add");
    expect(resolveVerb("wiki", {})?.id).toBe("wiki_update");
    expect(resolveVerb("wiki_rewrite")?.id).toBe("wiki_rewrite");
    expect(resolveVerb("unknown_verb")).toBeUndefined();
  });

  it("resolves preview, check, and history labels across ko/en/fr without missing keys", async () => {
    for (const uiLang of ["ko", "en", "fr"] as const) {
      await ensureLocale(uiLang);
      useSettingsStore.setState({ uiLang });
      for (const entry of VERB_CATALOG) {
        const preview = verbPreviewLabel(entry.id);
        const check = verbCheckLabel(entry.id);
        const history = verbHistoryLabel(entry.id);
        expect(preview).toBeTruthy();
        expect(preview).not.toContain("roles.");
        expect(check).toBeTruthy();
        expect(check).not.toContain("roles.");
        expect(history).toBeTruthy();
        expect(history).not.toContain("roles.");
      }
    }
    expect(verbPreviewLabel("answer")).not.toContain("roles.");
    expect(verbCheckLabel("answer")).not.toContain("roles.");
    expect(verbHistoryLabel("answer")).toBeNull();
    expect(verbHistoryLabel("fetch_rss")).toBeNull();
  });

  it("derives result field names and AI profile support from catalog entries", () => {
    expect(verbResultField("move")).toBe("move_to");
    expect(verbResultField("tidy")).toBe("move_to");
    expect(verbResultField("report")).toBe("into");
    expect(verbResultField("summarize")).toBe("into");
    expect(verbResultField("wiki", { wiki_mode: "add" })).toBe("into");
    expect(verbResultField("meta")).toBeNull();
    expect(verbResultField("lint")).toBeNull();
    expect(verbResultField("rewrite")).toBeNull();

    expect(verbSupportsAiProfile("tidy")).toBe(true);
    expect(verbSupportsAiProfile("wiki")).toBe(true);
    expect(verbSupportsAiProfile("wiki_add")).toBe(true);
    expect(verbSupportsAiProfile("answer")).toBe(true);
    expect(verbSupportsAiProfile("meta", { ridesTidy: false })).toBe(true);
    expect(verbSupportsAiProfile("meta", { ridesTidy: true })).toBe(false);
    expect(verbSupportsAiProfile("move")).toBe(false);
    expect(verbSupportsAiProfile("lint")).toBe(false);
    expect(verbSupportsAiProfile("report")).toBe(false);
  });
});
