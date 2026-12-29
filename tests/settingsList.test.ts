import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SETTINGS } from "../src/types.ts";
import { findSettings, SETTINGS_PAGES, THEMES } from "../src/ui/settingsList.ts";

const all = SETTINGS_PAGES.flatMap((page) => page.groups).flatMap((group) => group.settings);

test("every setting is on one page, and can show its default", () => {
  const { look: _look, ...settings } = DEFAULT_SETTINGS; // `look` isn't for the user
  assert.deepEqual(all.map((setting) => setting.key).sort(), Object.keys(settings).sort());

  for (const setting of all) {
    const value = DEFAULT_SETTINGS[setting.key];
    if (setting.kind === "switch") assert.equal(typeof value, "boolean", setting.key);
    if (setting.kind === "choice" || setting.kind === "list") {
      assert.ok(setting.options.some(([option]) => option === value), setting.key);
    }
    if (setting.kind === "slider") {
      const steps = ((value as number) - setting.min) / setting.step;
      assert.ok(steps >= 0 && Math.abs(steps - Math.round(steps)) < 1e-6, setting.key);
      assert.ok((value as number) <= setting.max, setting.key);
    }
  }
  assert.ok(THEMES.some((theme) => theme.value === DEFAULT_SETTINGS.theme));
});

test("a setting is found by words of its name, its description or its choices", () => {
  const keys = (query: string) => findSettings(query).flatMap((found) => found.settings.map((s) => s.key));
  assert.deepEqual(keys("line numbers"), ["lineNumbers"]);
  assert.deepEqual(keys("NORD"), ["theme"]);
  assert.deepEqual(keys("trash"), ["confirmDelete"]);
  assert.deepEqual(keys("git itself every"), ["gitEnabled"]);
  assert.deepEqual(keys("nothing like this"), []);
});
