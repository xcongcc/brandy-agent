import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "./toast";
import { useSaveAction, type SaveRun } from "./use-save-action";

vi.mock("./toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let host: HTMLDivElement;
let root: Root;
let state: { busy: boolean; run: SaveRun };

function Probe() {
  state = useSaveAction();
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(toast.error).mockClear();
  host = document.createElement("div");
  root = createRoot(host);
  act(() => root.render(createElement(Probe)));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function deferred() {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("useSaveAction", () => {
  it("is busy while the action runs and shows no toast when it succeeds", async () => {
    const step = deferred();
    let done!: Promise<void>;
    act(() => {
      done = state.run(() => step.promise);
    });
    expect(state.busy).toBe(true);
    await act(async () => {
      step.resolve();
      await done;
    });
    expect(state.busy).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a failure in an error toast, mapped by describe, and clears busy", async () => {
    await act(() => state.run(() => Promise.reject(new Error("refused"))));
    expect(toast.error).toHaveBeenLastCalledWith("refused");
    expect(state.busy).toBe(false);
    await act(() =>
      state.run(
        () => Promise.reject("plain"),
        (err) => `mapped ${String(err)}`,
      ),
    );
    expect(toast.error).toHaveBeenLastCalledWith("mapped plain");
  });

  it("clears busy when the first of two overlapping runs ends", async () => {
    const first = deferred();
    const second = deferred();
    let a!: Promise<void>;
    let b!: Promise<void>;
    act(() => {
      a = state.run(() => first.promise);
      b = state.run(() => second.promise);
    });
    await act(async () => {
      first.resolve();
      await a;
    });
    expect(state.busy).toBe(false);
    await act(async () => {
      second.resolve();
      await b;
    });
  });
});
