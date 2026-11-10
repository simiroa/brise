import { describe, it, expect } from "vitest";
import { weatherKind, weatherVisual, type WeatherKind } from "./weatherIcons";

describe("weatherKind", () => {
  const cases: [number, WeatherKind][] = [
    [0, "clear"], [1, "partly"], [2, "partly"], [3, "overcast"], [45, "fog"], [48, "fog"],
    [51, "rain"], [57, "rain"], [61, "rain"], [64, "rain"], [66, "rain"], [67, "rain"],
    [65, "heavy"], [80, "heavy"], [82, "heavy"],
    [71, "snow"], [75, "snow"], [77, "snow"], [85, "snow"], [86, "snow"],
    [95, "thunder"], [99, "thunder"], [123, "unknown"],
  ];
  it.each(cases)("code %i -> %s", (code, kind) => expect(weatherKind(code)).toBe(kind));
  it("visual carries kind; night swaps the static icon only", () => {
    expect(weatherVisual(0, true).kind).toBe("clear");
    expect(weatherVisual(0, true).Icon).not.toBe(weatherVisual(0, false).Icon);
    expect(weatherVisual(81, true).Icon).not.toBe(weatherVisual(81, false).Icon);
  });
});
