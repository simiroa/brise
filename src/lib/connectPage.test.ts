// @vitest-environment node
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// /connect 안내 페이지(src-tauri/src/sync_server/assets/connect.html)의 링크 생성 순수 함수만 잘라 평가한다.
const html = readFileSync("src-tauri/src/sync_server/assets/connect.html", "utf8");
const pure = html.split("/*PURE:START*/")[1]?.split("/*PURE:END*/")[0] ?? "";
const buildLinks = new Function(`${pure}; return buildLinks;`)() as (
  origin: string,
  token: string | null,
) => null | Record<"install" | "info" | "connectUrl" | "browser" | "deeplink" | "intent", string>;

const O = "http://100.90.12.3:7332";

describe("connect.html buildLinks", () => {
  it("token 이 없으면 링크를 만들지 않는다", () => {
    expect(buildLinks(O, null)).toBeNull();
    expect(buildLinks(O, "")).toBeNull();
  });

  it("설치·브라우저·딥링크·intent 주소를 만든다", () => {
    const l = buildLinks(O, "tok")!;
    expect(l.install).toBe(`${O}/api/v1/shell/brise.apk?token=tok`);
    expect(l.info).toBe(`${O}/api/v1/shell/info?token=tok`);
    expect(l.browser).toBe(`${O}/app?token=tok`);
    expect(l.connectUrl).toBe(`${O}/app?token=tok`);
    expect(l.deeplink).toBe(`brise://connect?u=${encodeURIComponent(O)}&t=tok`);
    expect(l.intent).toBe(
      `intent://connect?u=${encodeURIComponent(O)}&t=tok#Intent;scheme=brise;package=com.brise.shell;` +
        `S.browser_fallback_url=${encodeURIComponent(`${O}/connect?token=tok`)};end`,
    );
  });

  it("token 의 특수문자는 모든 링크에서 인코딩된다(intent 구분자 ; # 포함)", () => {
    const l = buildLinks(O, "a b&c=d;e#f/é")!;
    const enc = encodeURIComponent("a b&c=d;e#f/é");
    for (const u of [l.install, l.info, l.browser, l.deeplink, l.intent]) expect(u).toContain(enc);
    expect(l.intent.split("#Intent;").length).toBe(2); // 토큰의 # 가 fragment 를 더 만들지 않는다
    expect(l.intent.match(/;end$/)).not.toBeNull();
    expect(l.deeplink).not.toMatch(/[ ;#]/);
  });
});
