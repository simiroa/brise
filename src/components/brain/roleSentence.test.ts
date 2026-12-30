import { describe, it, expect } from "vitest";
import { roleSentence, type UserRoleDef } from "./roleSentence";

// 테스트 로케일은 en — 문장 틀(키)이 바뀌지 않았는지 + 정의의 값이 문장에 들어가는지를 본다.
const user = (over: Partial<UserRoleDef>): UserRoleDef => ({
  kind: "move",
  name: "이름",
  condition: "",
  trigger_kind: "arrive",
  trigger: {},
  scope: { folders: ["inbox"] },
  result: { where: "note_itself", move_to: { folders: ["rec"] } },
  config: {},
  ...over,
});
const ctx = {
  folderName: (id: string) => ({ inbox: "받은편지함", rec: "기록" })[id],
  presetName: (id: string) => ({ p1: "아침 정리" })[id],
  roleName: (id: string) => ({ r1: "앞 역할" })[id],
};

describe("roleSentence", () => {
  it("tidy: source folder name, period and time come from the definition", () => {
    const s = roleSentence({ kind: "tidy", period: "daily", at: "03:00", sourceName: "받은편지함" });
    expect(s).toContain("받은편지함");
    expect(s).toContain("03:00");
    expect(roleSentence({ kind: "tidy", period: "weekly", at: "03:00" })).not.toEqual(s.replace("받은편지함", "Inbox"));
  });

  it("report: each period reads differently and weekly/monthly carry the weekday", () => {
    const all = ["twice_daily", "daily", "weekly", "monthly"].map((period) => roleSentence({ kind: "report", period, day: 0 }));
    expect(new Set(all).size).toBe(4);
    expect(roleSentence({ kind: "report", period: "weekly", day: 0 })).not.toEqual(roleSentence({ kind: "report", period: "weekly", day: 2 }));
  });

  it("folder purpose: one sentence per purpose, with the folder name", () => {
    const roles = ["source", "material", "record", "wiki"].map((role) => roleSentence({ kind: "folder", role, name: "자료함" }));
    expect(new Set(roles).size).toBe(4);
    for (const s of roles) expect(s).toContain("자료함");
  });

  it("move role: names the scope and destination folders, and the condition when there is one", () => {
    const plain = roleSentence({ kind: "role", role: user({}) }, ctx);
    expect(plain).toContain("받은편지함");
    expect(plain).toContain("기록");
    expect(plain).not.toContain("회의록");
    expect(roleSentence({ kind: "role", role: user({ condition: "회의록이면" }) }, ctx)).toContain("회의록이면");
  });

  it("unknown folder ids render as ? instead of throwing", () => {
    expect(roleSentence({ kind: "role", role: user({ scope: { folders: ["gone"] } }) }, ctx)).toContain("?");
    expect(roleSentence({ kind: "role", role: user({}) })).toContain("?"); // ctx 없이도
  });

  it("repeat / after / manual triggers prefix the sentence; arrive does not", () => {
    const arrive = roleSentence({ kind: "role", role: user({}) }, ctx);
    const repeat = roleSentence({ kind: "role", role: user({ trigger_kind: "repeat", trigger: { rrule: "FREQ=WEEKLY", time: "07:30" } }) }, ctx);
    expect(repeat).toContain("07:30");
    expect(repeat).toContain(arrive);
    expect(roleSentence({ kind: "role", role: user({ trigger_kind: "after", trigger: { after_id: "r1" } }) }, ctx)).toContain("앞 역할");
    const manual = roleSentence({ kind: "role", role: user({ trigger_kind: "manual" }) }, ctx);
    expect(manual).not.toEqual(arrive);
    expect(manual).toContain(arrive);
  });

  it("meta role lists the fields it fills", () => {
    const s = roleSentence({ kind: "role", role: user({ kind: "meta", config: { fields: ["tags", "date"] }, result: {} }) }, ctx);
    expect(s).toContain("받은편지함");
    expect(s.split("·").length).toBeGreaterThan(1);
  });

  it("answer role names its preset, or says it is missing", () => {
    const base = { kind: "answer" as const, trigger_kind: "repeat" as const, trigger: { rrule: "FREQ=DAILY", time: "08:00" }, scope: {}, result: {} };
    expect(roleSentence({ kind: "role", role: user({ ...base, config: { preset_id: "p1" } }) }, ctx)).toContain("아침 정리");
    const missing = roleSentence({ kind: "role", role: user({ ...base, config: { preset_id: "nope" } }) }, ctx);
    expect(missing).not.toContain("아침 정리");
    expect(missing).toContain("08:00");
  });
  it("move: a destination named by role reads as the role label (start-modal proposals point at roles)", () => {
    const s = roleSentence({ kind: "role", role: user({ result: { where: "note_itself", move_to: { roles: ["record"] } } }) }, ctx);
    expect(s).not.toContain("?");
    expect(s).toContain("Records");
  });
});
