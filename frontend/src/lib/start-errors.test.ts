import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "./i18n";
import { localizeStartError } from "./start-errors";

afterEach(() => setLocale("en"));

// The texts below are what internal/agent returns from Manager.Start.
const NOT_AVAILABLE =
  "brandy's bridge is not available: mkdir /data/extensions: not a directory. Free disk space or fix the permissions of /data/extensions, then start the chat again";
const NOT_STARTED =
  "brandy's bridge did not start in pi 1.6.0 (bridge 19): no handshake before get_state. Update pi to a supported version or start the chat again; Settings → Diagnostics shows the pi in use";
const MISSING =
  "pi 1.9.0 lacks APIs brandy's bridge needs: pi.setActiveTools, ctx.ui.select (bridge 19). Install a pi version brandy supports (>=1.6.0, <2.0.0) and check it again in Settings";

describe("localizeStartError", () => {
  it("localizes the resume error when the previous pi process has not exited", () => {
    const error = "the previous pi process has not exited; try opening the session again";
    expect(localizeStartError(error)).toBe(
      "The previous pi process has not exited. Try opening the session again.",
    );
    setLocale("zh");
    expect(localizeStartError(error)).toBe("之前的 pi 进程尚未退出。请尝试重新打开此对话。");
  });
  it("shows the bridge start errors in Chinese with their details", () => {
    setLocale("zh");
    expect(localizeStartError(NOT_AVAILABLE)).toBe(
      "brandy 的 bridge 不可用：mkdir /data/extensions: not a directory。请释放磁盘空间或修复 /data/extensions 的权限，然后重新开始对话。",
    );
    expect(localizeStartError(NOT_STARTED)).toBe(
      "brandy 的 bridge 未能在 pi 1.6.0 中启动（bridge 19）：no handshake before get_state。请把 pi 更新到支持的版本，或重新开始对话；可在“设置 → 诊断”中查看正在使用的 pi。",
    );
    expect(localizeStartError(MISSING)).toBe(
      "pi 1.9.0 缺少 brandy 的 bridge 所需的 API：pi.setActiveTools, ctx.ui.select（bridge 19）。请安装 brandy 支持的 pi 版本（>=1.6.0, <2.0.0），然后在设置中重新检查。",
    );
  });

  it("ends the English text with a period and keeps other errors", () => {
    expect(localizeStartError(MISSING)).toBe(`${MISSING}.`);
    expect(localizeStartError("session file: no such file")).toBe("session file: no such file");
    setLocale("zh");
    expect(localizeStartError("session file: no such file")).toBe("session file: no such file");
  });
});
