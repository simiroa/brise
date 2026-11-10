import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ChatMemoryExtractModal } from "./ChatMemoryExtractModal";

describe("ChatMemoryExtractModal", () => {
  it("후보는 처음엔 전부 체크돼 있고, 체크를 풀면 남은 것만 저장한다", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<ChatMemoryExtractModal candidates={[{ kind: "memory", text: "가" }, { kind: "memory", text: "나" }, { kind: "memory", text: "다" }]} onSave={onSave} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId("chat-memory-extract-item-1"));
    fireEvent.click(screen.getByTestId("chat-memory-extract-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ kind: "memory", text: "가" }, { kind: "memory", text: "다" }]));
  });

  it("후보가 없으면 안내 한 줄만 보이고 저장 단추는 없다", () => {
    render(<ChatMemoryExtractModal candidates={[]} onSave={vi.fn()} onClose={() => {}} />);
    expect(screen.getByTestId("chat-memory-extract-empty")).toBeTruthy();
    expect(screen.queryByTestId("chat-memory-extract-save")).toBeNull();
  });

  it("onOpenMemory 가 없으면(브라우저) 저장된 기억 보기 단추를 숨긴다", () => {
    const { rerender } = render(<ChatMemoryExtractModal candidates={[{ kind: "memory", text: "가" }]} onSave={vi.fn()} onClose={() => {}} />);
    expect(screen.queryByTestId("chat-memory-extract-open")).toBeNull();
    const open = vi.fn();
    rerender(<ChatMemoryExtractModal candidates={[{ kind: "memory", text: "가" }]} onSave={vi.fn()} onOpenMemory={open} onClose={() => {}} />);
    fireEvent.click(screen.getByTestId("chat-memory-extract-open"));
    expect(open).toHaveBeenCalled();
  });
  it("배지를 누르면 기억↔결정이 바뀌고 저장에 실린다; 꺼짐이면 배지가 없다", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <ChatMemoryExtractModal candidates={[{ kind: "memory", text: "가" }]} onSave={onSave} onClose={() => {}} allowDecision />,
    );
    fireEvent.click(screen.getByTestId("chat-tidy-kind-0"));
    fireEvent.click(screen.getByTestId("chat-memory-extract-save"));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ kind: "decision", text: "가" }]));
    rerender(<ChatMemoryExtractModal candidates={[{ kind: "decision", text: "나" }]} onSave={onSave} onClose={() => {}} />);
    expect(screen.queryByTestId("chat-tidy-kind-0")).toBeNull();
  });
});
