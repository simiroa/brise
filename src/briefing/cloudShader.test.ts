import { describe, expect, it } from "vitest";
import { cloudLook, cloudSpan } from "./cloudShader";

describe("cloudLook — 구름량에 따라 뭉게에서 흐름으로, 덮는 면적은 늘기만 한다", () => {
  it("1→4 로 갈수록 섞임(뭉게)과 임계가 줄어든다", () => {
    const l = [1, 2, 3, 4].map(cloudLook);
    for (let i = 1; i < l.length; i++) {
      expect(l[i].mix).toBeLessThan(l[i - 1].mix);
      expect(l[i].threshold).toBeLessThan(l[i - 1].threshold);
    }
  });
  it("범위 밖 값은 끝으로 붙인다", () => {
    expect(cloudLook(0)).toEqual(cloudLook(1));
    expect(cloudLook(9)).toEqual(cloudLook(4));
  });
});

describe("cloudSpan — 구름 덩이 크기를 픽셀로 비슷하게", () => {
  it("카드가 높으면 넓게 보고, 양 끝은 막는다", () => {
    expect(cloudSpan(165)).toBe(1);
    expect(cloudSpan(330)).toBe(2);
    expect(cloudSpan(900)).toBe(2);
    expect(cloudSpan(60)).toBe(0.85);
  });
});
