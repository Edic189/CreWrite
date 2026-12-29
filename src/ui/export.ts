// The export dialog: what to export, to which kind of file, and how it looks there. It
// starts with what was chosen the last time.

import type { ExportOptions, Settings } from "../types";
import { make, segments, settingRow } from "./controls.ts";
import { openDialog } from "./modal.ts";
import { plainControl } from "./settingControl.ts";
import { EXPORT_GROUPS, type PlainSetting } from "./settingsList.ts";

export interface ExportContext {
  activePath: string | null;
  selectedDir: string; // "" = vault root
}

export interface ExportRequest {
  scope: ExportOptions["scope"];
  /** Of the note or the folder; "" for the vault. */
  path: string;
  /** With what was changed in the dialog. */
  settings: Settings;
}

/** Ask what to export. Resolves to null if cancelled. */
export async function askExport(ctx: ExportContext, settings: Settings): Promise<ExportRequest | null> {
  let chosen = { ...settings };

  const paths = { note: ctx.activePath, folder: ctx.selectedDir, vault: "" };
  const scopes: [ExportOptions["scope"], string][] = [["vault", "All notes"]];
  if (ctx.selectedDir) scopes.unshift(["folder", `“${ctx.selectedDir.split("/").pop()}”`]);
  if (ctx.activePath) scopes.unshift(["note", "This note"]);
  let scope = scopes[0][0];

  const syncs: (() => void)[] = [];
  const sync = () => syncs.forEach((run) => run());
  /** What has an effect on what is exported. One note is always in one file. */
  const works = ({ key, works }: PlainSetting) => {
    if (scope === "note" && (key === "exportCombine" || key === "exportNewPage")) return false;
    return works?.(chosen) ?? true;
  };
  const row = (setting: PlainSetting) => {
    const control = plainControl(setting, (value) => {
      chosen = { ...chosen, [setting.key]: value };
      sync();
    });
    const el = settingRow(setting.label, control, setting.help);
    syncs.push(() => {
      control.set(chosen[setting.key] as never);
      el.hidden = !works(setting);
    });
    return el;
  };

  const what = segments(scopes, (value) => {
    scope = value;
    sync();
  });
  what.set(scope);
  const groups = EXPORT_GROUPS.map(({ title, settings }, index) => {
    const rows = settings.map((setting) => row(setting as PlainSetting));
    if (index === 0) rows.unshift(settingRow("What", what));
    const group = make("section", "export-group", ...(title ? [make("h2", "settings-group-title", title)] : []), ...rows);
    syncs.push(() => (group.hidden = rows.every((el) => el.hidden)));
    return group;
  });
  sync();

  const confirmed = await openDialog({
    title: "Export",
    className: "export-card",
    content: [make("div", "export-rows", ...groups)],
    confirmLabel: "Export…",
  });
  return confirmed ? { scope, path: paths[scope] ?? "", settings: chosen } : null;
}
