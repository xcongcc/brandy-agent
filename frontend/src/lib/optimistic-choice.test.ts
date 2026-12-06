import { afterEach, expect, it, vi } from "vitest";
import { idleChoiceRevision, saveOptimisticChoice } from "./optimistic-choice";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("./toast", () => ({ toast }));

afterEach(() => {
  toast.error.mockReset();
});

function store(initial: string) {
  let value = initial;
  return {
    get: () => value,
    apply: (update: (current: string) => string) => {
      value = update(value);
    },
  };
}

function deferred() {
  let reject: (err: Error) => void = () => {};
  let resolve: () => void = () => {};
  const promise = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

it("keeps the new value and commits it when the save succeeds", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  await saveOptimisticChoice({ committed, next: "teal", apply: state.apply, save: async () => {} });
  expect(state.get()).toBe("teal");
  expect(committed.current).toBe("teal");
  expect(toast.error).not.toHaveBeenCalled();
});

it("restores the saved value and shows the error when the save fails", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const pending = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: async () => {
      throw new Error("settings.json is read-only");
    },
  });
  expect(state.get()).toBe("teal");
  await expect(pending).resolves.toBeUndefined();
  expect(state.get()).toBe("amber");
  expect(committed.current).toBe("amber");
  expect(toast.error).toHaveBeenCalledWith("settings.json is read-only");
});

it("leaves a newer choice alone when an older save fails", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const save = deferred();
  const pending = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: () => save.promise,
  });
  state.apply(() => "ink");
  save.reject(new Error("write failed"));
  await pending;
  expect(state.get()).toBe("ink");
  expect(toast.error).toHaveBeenCalledWith("write failed");
});

it("returns to the saved value when two overlapping saves fail in order", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const first = deferred();
  const second = deferred();
  const firstSave = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: () => first.promise,
  });
  const secondSave = saveOptimisticChoice({
    committed,
    next: "ink",
    apply: state.apply,
    save: () => second.promise,
  });
  expect(state.get()).toBe("ink");
  first.reject(new Error("first failed"));
  await firstSave;
  expect(state.get()).toBe("ink");
  second.reject(new Error("second failed"));
  await secondSave;
  expect(state.get()).toBe("amber");
  expect(committed.current).toBe("amber");
});

it("runs saves of one setting in order, so a newer failure cannot overtake an older success", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const first = deferred();
  const secondSave = vi.fn(async () => {
    throw new Error("second failed");
  });
  const firstChoice = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: () => first.promise,
  });
  const secondChoice = saveOptimisticChoice({
    committed,
    next: "ink",
    apply: state.apply,
    save: secondSave,
  });
  expect(state.get()).toBe("ink");
  await Promise.resolve();
  expect(secondSave).not.toHaveBeenCalled();

  first.resolve();
  await firstChoice;
  await secondChoice;
  expect(secondSave).toHaveBeenCalledTimes(1);
  expect(committed.current).toBe("teal");
  expect(state.get()).toBe("teal");
  expect(toast.error).toHaveBeenCalledWith("second failed");
});

it("reports idle revisions only after the current queue tail settles", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const first = deferred();
  const second = deferred();
  const revision = idleChoiceRevision(committed);
  expect(revision).toBeDefined();
  const firstChoice = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: () => first.promise,
  });
  const secondChoice = saveOptimisticChoice({
    committed,
    next: "ink",
    apply: state.apply,
    save: () => second.promise,
  });
  expect(idleChoiceRevision(committed)).toBeUndefined();
  first.resolve();
  await firstChoice;
  expect(idleChoiceRevision(committed)).toBeUndefined();
  second.reject(new Error("failed"));
  await secondChoice;
  expect(idleChoiceRevision(committed)).not.toBeUndefined();
  expect(idleChoiceRevision(committed)).not.toBe(revision);
  expect(state.get()).toBe("teal");
});

it("keeps a repeated choice when its first save fails and a queued one succeeds", async () => {
  const state = store("amber");
  const committed = { current: "amber" };
  const first = deferred();
  const firstChoice = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: () => first.promise,
  });
  const secondChoice = saveOptimisticChoice({
    committed,
    next: "teal",
    apply: state.apply,
    save: async () => {},
  });
  first.reject(new Error("first failed"));
  await firstChoice;
  expect(state.get()).toBe("teal");
  expect(toast.error).toHaveBeenCalledWith("first failed");
  await secondChoice;
  expect(committed.current).toBe("teal");
  expect(state.get()).toBe("teal");
});
