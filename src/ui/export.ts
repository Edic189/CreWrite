// The export dialog: what to export, and to which kind of file.

import { type Control, make, segments, settingRow, switchControl } from "./controls.ts";
import { openDialog } from "./modal.ts";

export interface ExportContext {
  activePath: string | null;
  selectedDir: string; // "" = vault root
}

/** What the dialog starts with (the user's saved Export settings). */
export interface ExportDefaults {
  format: "pdf" | "docx";
  combine: boolean;
  stripFrontmatter: boolean;
}

export interface ExportOptions extends ExportDefaults {
  scope: "note" | "folder" | "vault";
  path: string; // note path, folder path, or "" for the vault
}

/** Ask what to export. Resolves to null if cancelled. */
export async function askExport(ctx: ExportContext, defaults: ExportDefaults): Promise<ExportOptions | null> {
  const chosen: ExportOptions = { ...defaults, scope: "vault", path: "" };

  const paths = { note: ctx.activePath, folder: ctx.selectedDir, vault: "" };
  const scopes: [ExportOptions["scope"], string][] = [["vault", "All notes"]];
  if (ctx.selectedDir) scopes.unshift(["folder", `“${ctx.selectedDir.split("/").pop()}”`]);
  if (ctx.activePath) scopes.unshift(["note", "This note"]);
  chosen.scope = scopes[0][0];

  const formats = segments<ExportOptions["format"]>(
    [["pdf", "PDF"], ["docx", "Word"]],
    (format) => (chosen.format = format),
  );
  const several = row("Several notes in one file", switchControl((on) => (chosen.combine = on)), defaults.combine);
  const showSeveral = () => (several.hidden = chosen.scope === "note");
  showSeveral();
  const content = [
    row("What", segments(scopes, (scope) => {
      chosen.scope = scope;
      showSeveral();
    }), chosen.scope),
    row("File type", formats, defaults.format),
    several,
    row(
      "Leave out properties",
      switchControl((on) => (chosen.stripFrontmatter = on)),
      defaults.stripFrontmatter,
      "The part between the --- lines at the top of a note.",
    ),
  ];

  const confirmed = await openDialog({
    title: "Export",
    className: "export-card",
    content: [make("div", "export-rows", ...content)],
    confirmLabel: "Export…",
  });
  if (!confirmed) return null;
  return { ...chosen, path: paths[chosen.scope] ?? "", combine: chosen.scope === "note" || chosen.combine };
}

function row<T>(label: string, control: Control<T>, value: T, help?: string): HTMLElement {
  control.set(value);
  return settingRow(label, control as Control<never>, help);
}
