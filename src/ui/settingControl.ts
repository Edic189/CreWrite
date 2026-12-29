// The control of a setting that is a plain value: in the settings and in the export dialog.

import { type Control, list, segments, slider, switchControl } from "./controls.ts";
import type { PlainSetting } from "./settingsList.ts";

export function plainControl(setting: PlainSetting, onChange: (value: unknown) => void): Control<never> {
  switch (setting.kind) {
    case "switch":
      return switchControl(onChange);
    case "choice":
      return segments(setting.options, onChange);
    case "list":
      return list(setting.options, onChange);
    case "slider":
      return slider(setting, (value) => onChange(Math.round(value * 10) / 10));
  }
}
