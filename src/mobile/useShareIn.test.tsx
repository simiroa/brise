import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, waitFor } from "@testing-library/react";

const hasImportBridge = vi.fn<() => boolean>();
const pullPendingImport = vi.fn<() => Promise<ShellImportBatch | null>>();
const ackImport = vi.fn<(id: string) => Promise<void>>();

vi.mock("../lib/nativeBridge", async (orig) => ({
  ...(await orig<typeof import("../lib/nativeBridge")>()),
  getNativeBridge: () => (hasImportBridge() ? ({} as never) : null),
}));

vi.mock("./mobileImportBridge", () => ({
  hasImportBridge: () => hasImportBridge(),
  pullPendingImport: () => pullPendingImport(),
  ackImport: (id: string) => ackImport(id),
}));

import { IMPORT_READY_EVENT, useShareIn } from "./useShareIn";
import type { ImportPlan, ShellImportBatch } from "./mobileImport";

function Host({ idle, onPlan }: { idle: boolean; onPlan: (p: ImportPlan) => void }) {
  useShareIn(idle, onPlan);
  return null;
}

const batch = (id: string, overrides: Partial<ShellImportBatch> = {}): ShellImportBatch => ({
  importId: id,
  subject: "",
  text: "shared text",
  markdown: false,
  textError: false,
  items: [],
  omitted: 0,
  ...overrides,
});

describe("useShareIn", () => {
  beforeEach(() => {
    hasImportBridge.mockReset().mockReturnValue(true);
    pullPendingImport.mockReset().mockResolvedValue(null);
    ackImport.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("delivers a batch once per importId even if ready/visibility events fire again", async () => {
    const b = batch("imp-dedupe-1", { text: "hello" });
    pullPendingImport.mockResolvedValue(b);
    const onPlan = vi.fn();

    render(<Host idle onPlan={onPlan} />);

    await waitFor(() => expect(onPlan).toHaveBeenCalledTimes(1));
    expect(onPlan.mock.calls[0][0]).toMatchObject({ importId: "imp-dedupe-1", text: "hello", hasContent: true });

    await act(async () => {
      window.dispatchEvent(new Event(IMPORT_READY_EVENT));
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });

    await waitFor(() => expect(pullPendingImport.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(onPlan).toHaveBeenCalledTimes(1);
    expect(ackImport).not.toHaveBeenCalled();
  });

  it("does not pull while idle is false, and pulls once idle becomes true", async () => {
    const b = batch("imp-idle-1", { subject: "Doc", text: "# Heading", markdown: true });
    pullPendingImport.mockResolvedValue(b);
    const onPlan = vi.fn();

    const { rerender } = render(<Host idle={false} onPlan={onPlan} />);

    await act(async () => {
      window.dispatchEvent(new Event(IMPORT_READY_EVENT));
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(pullPendingImport).not.toHaveBeenCalled();
    expect(onPlan).not.toHaveBeenCalled();

    rerender(<Host idle onPlan={onPlan} />);

    await waitFor(() => expect(onPlan).toHaveBeenCalledTimes(1));
    expect(onPlan.mock.calls[0][0]).toMatchObject({
      importId: "imp-idle-1",
      title: "Doc",
      text: "# Heading",
      markdown: true,
    });
  });

  it("immediately acks empty batches without calling onPlan", async () => {
    pullPendingImport.mockResolvedValue(batch("imp-empty-1", { subject: "   ", text: "   ", items: [] }));
    const onPlan = vi.fn();

    render(<Host idle onPlan={onPlan} />);

    await waitFor(() => expect(ackImport).toHaveBeenCalledWith("imp-empty-1"));
    expect(onPlan).not.toHaveBeenCalled();
  });

  it("does not pull when the import bridge is absent", async () => {
    hasImportBridge.mockReturnValue(false);
    const onPlan = vi.fn();

    render(<Host idle onPlan={onPlan} />);

    await act(async () => {
      window.dispatchEvent(new Event(IMPORT_READY_EVENT));
      await Promise.resolve();
    });
    expect(pullPendingImport).not.toHaveBeenCalled();
    expect(onPlan).not.toHaveBeenCalled();
  });

  it("pulls a newly arrived batch on brise-import-ready and ignores visibilitychange while hidden", async () => {
    pullPendingImport.mockResolvedValueOnce(null).mockResolvedValueOnce(batch("imp-event-1", { text: "later" }));
    const onPlan = vi.fn();

    render(<Host idle onPlan={onPlan} />);
    await waitFor(() => expect(pullPendingImport).toHaveBeenCalledTimes(1));

    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(pullPendingImport).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event(IMPORT_READY_EVENT));
      await Promise.resolve();
    });
    await waitFor(() => expect(onPlan).toHaveBeenCalledTimes(1));
    expect(onPlan.mock.calls[0][0]).toMatchObject({ importId: "imp-event-1", text: "later" });
  });
});
