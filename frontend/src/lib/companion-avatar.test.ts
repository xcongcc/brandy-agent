import { describe, expect, it } from "vitest";

import { readCompanionAvatar } from "./companion-avatar";

describe("readCompanionAvatar", () => {
  it("rejects oversized input before decoding it", async () => {
    const file = new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.png", {
      type: "image/png",
    });
    await expect(readCompanionAvatar(file)).rejects.toThrow("Choose an image of 8 MB or less.");
  });

  it("rejects a non-image regardless of its name and MIME type", async () => {
    const file = new File(["<svg/>"], "fake.png", { type: "image/png" });
    await expect(readCompanionAvatar(file)).rejects.toThrow("Choose a PNG, JPEG, or WebP image.");
  });
});
