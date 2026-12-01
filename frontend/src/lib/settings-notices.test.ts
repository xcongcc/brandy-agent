import { expect, it } from "vitest";
import { settingsNotices } from "./settings-notices";

const path = "/Users/you/.brandy-agent/settings.json";

it("announces nothing for a healthy settings file", () => {
  expect(settingsNotices()({ settingsPath: path })).toEqual([]);
});

it("announces a damaged file once per backup", () => {
  const next = settingsNotices();
  const first = {
    settingsPath: path,
    settingsRecovery: { backup: `${path}.corrupt-1`, reason: "x" },
  };
  expect(next(first)).toEqual([{ kind: "damaged", backup: `${path}.corrupt-1` }]);
  expect(next(first)).toEqual([]);
  const later = {
    settingsPath: path,
    settingsRecovery: { backup: `${path}.corrupt-2`, reason: "x" },
  };
  expect(next(later)).toEqual([{ kind: "damaged", backup: `${path}.corrupt-2` }]);
});

it("announces a backup that first appears on a later bootstrap", () => {
  const next = settingsNotices();
  expect(next({ settingsPath: path })).toEqual([]);
  const reloaded = {
    settingsPath: path,
    settingsRecovery: { backup: `${path}.corrupt-1`, reason: "x" },
  };
  expect(next(reloaded)).toEqual([{ kind: "damaged", backup: `${path}.corrupt-1` }]);
  expect(next(reloaded)).toEqual([]);
});

it("announces an unreadable file once", () => {
  const next = settingsNotices();
  const boot = { settingsPath: path, settingsLoadError: "permission denied" };
  expect(next(boot)).toEqual([{ kind: "unreadable", path }]);
  expect(next(boot)).toEqual([]);
});
