import { beforeEach, expect, it, vi } from "vitest";
import { resolveMetaOverwrite } from "./brainProposalActions";

const call = vi.hoisted(() => vi.fn());
vi.mock("./invoke", () => ({ call }));
vi.mock("./undo", () => ({ showUndoToast: vi.fn() }));
beforeEach(() => call.mockReset());

it.each(["accepted", "dismissed"] as const)("keeps only unprocessed IDs after partial %s", async status => {
  call.mockResolvedValueOnce({ok:true}).mockRejectedValueOnce(Error("region"));
  const result = await resolveMetaOverwrite("n", ["date", "region", "later"], status);
  expect(result).toEqual({ completed: ["date"], failed: ["region"], unattempted: ["later"], reviewDone: false });
  expect(call).not.toHaveBeenCalledWith("brain_review_done", expect.anything());
});

it("retries only confirmation after all fields succeeded", async () => {
  call.mockResolvedValueOnce({ok:true}).mockRejectedValueOnce(Error("confirm"));
  const r = await resolveMetaOverwrite("n", ["date"], "accepted");
  expect(r).toEqual({completed:["date"], failed:[], unattempted:[], reviewDone:false});
  expect((await resolveMetaOverwrite("n", [], "accepted")).reviewDone).toBe(true);
  expect(call.mock.calls.map(([k]) => k)).toEqual(["suggestion_set_status","brain_review_done","brain_review_done"]);
});
