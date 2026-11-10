import { describe, expect, it } from "vitest";
import { parseMap, serializeMap } from "./model";
import { starterBody } from "./starters";

describe("starter marker", () => {
  it("starterBody carries it and sanitize keeps it", () => {
    const m = parseMap(starterBody("concept"))!;
    expect(m.starter).toBe("concept");
    expect(parseMap(serializeMap(m))!.starter).toBe("concept");
  });
  it("sanitize drops an empty marker", () => {
    expect(parseMap('{"v":2,"starter":"","nodes":[],"edges":[]}')!.starter).toBeUndefined();
  });
});
