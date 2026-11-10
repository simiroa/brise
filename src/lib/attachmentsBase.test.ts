import { describe, expect, it, vi } from "vitest";

vi.mock("./env", () => ({ isBrowser: () => true, getBrowserToken: () => "tok" }));
vi.mock("./baseDirCache", () => ({ createBaseDirCache: () => () => ({ baseDir: null, convert: null }) }));

import { useAttachmentsBase } from "./attachmentsBase";

describe("useAttachmentsBase (browser)", () => {
  it("렌더마다 같은 객체·convert 를 돌려준다(의존성으로 쓰는 useMemo/효과가 루프 돌지 않게)", () => {
    const a = useAttachmentsBase();
    const b = useAttachmentsBase();
    expect(b).toBe(a);
    expect(b.convert).toBe(a.convert);
    expect(a.convert?.("n1/a b.png")).toBe("n1/a%20b.png?token=tok");
  });
});
