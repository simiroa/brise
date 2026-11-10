import { describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { ReactFlowProvider, useStoreApi } from "@xyflow/react";
import { useConnectionGuard } from "./useConnectionGuard";

vi.mock("../../lib/diag", () => ({ reportFallback: vi.fn() }));

let api: ReturnType<typeof useStoreApi> | null = null;
function Probe() {
  useConnectionGuard();
  api = useStoreApi();
  return null;
}
const stick = () => api!.setState({ connection: { ...api!.getState().connection, inProgress: true } as never });
const stuck = () => api!.getState().connection.inProgress;
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));

describe("useConnectionGuard — 갇힌 연결선", () => {
  const open = () => render(<ReactFlowProvider><Probe /></ReactFlowProvider>);

  it("마우스를 놓은 뒤에도 연결이 진행 중으로 남아 있으면 취소한다", async () => {
    open();
    stick();
    expect(stuck()).toBe(true);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await tick();
    expect(stuck()).toBe(false);
  });

  it("Esc·창 포커스 상실에도 취소하고, 진행 중이 아니면 아무 일도 없다", async () => {
    open();
    stick();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(stuck()).toBe(false);
    stick();
    window.dispatchEvent(new Event("blur"));
    expect(stuck()).toBe(false);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    await tick();
    expect(stuck()).toBe(false);
  });
});
