// The settings: their pages on the left, the settings of one page on the right. Every
// change is applied at once.

import { DEFAULT_SETTINGS, type Settings, type Theme } from "../types";
import { type Control, make, radios, settingRow } from "./controls.ts";
import { type ColorKey, isHardToRead, readHex, shownColor } from "./colors.ts";
import { fontButton } from "./fontPicker.ts";
import { type FontKey, fontVariables } from "./fonts.ts";
import { iconSvg } from "./icons.ts";
import { confirmDialog } from "./modal.ts";
import { applyColors, themeColors } from "./ownColors.ts";
import { isAndroid } from "./platform.ts";
import { plainControl } from "./settingControl.ts";
import { COLORS, EXPORT_GROUPS, findSettings, type Setting, SETTINGS_PAGES, type SettingsPage, THEMES } from "./settingsList.ts";
import { View } from "./view.ts";

export interface SettingsCallbacks {
  /** Fired on every change with the full updated settings (apply + persist). */
  onChange: (settings: Settings) => void;
  /** The names of the fonts on this computer. */
  onFonts: () => Promise<string[]>;
  /** The connection to GitHub, or null if there is nothing to show. */
  onGitHub: () => Promise<HTMLElement | null>;
}

/** Version and paths, for the last page. */
export interface AboutInfo {
  version: string;
  configPath: string | null;
  vaultPath: string | null;
}

const PAGES = isAndroid ? SETTINGS_PAGES.filter((page) => page.groups !== EXPORT_GROUPS) : SETTINGS_PAGES;

const SAMPLE = `
  <h1>A piece of a note</h1>
  <p>This is how your notes look, both while you write and while you read them. Here is a
  <a>link to another note</a>, some <strong>bold</strong> and <em>italic</em> text, and
  <code>code</code>.</p>
  <ul><li>The first settings below change the letters.</li><li>The last two change how
  long the lines get.</li></ul>`;

/** Something of everything that has a colour. */
const COLOR_SAMPLE = `
  <h2>Heading</h2>
  <p>Text with a <a>link</a>, a <span class="tag" data-tag="">#tag</span>, a <mark>highlighted
  part</mark> and some <code>code</code>.</p>`;

export class SettingsPanel {
  private view = new View("Settings");
  private search = make("input", "search-field");
  private pages = make("div", "view-list");
  private settings: Settings = DEFAULT_SETTINGS;
  private about: AboutInfo = { version: "—", configPath: null, vaultPath: null };
  private shown: SettingsPage | "about" = SETTINGS_PAGES[0];
  /** Bring what is on the page in line with the settings. */
  private syncs: (() => void)[] = [];
  private fonts: Promise<string[]> | null = null;

  constructor(private cb: SettingsCallbacks) {
    this.search.type = "search";
    this.search.placeholder = "Find a setting";
    this.search.spellcheck = false;
    this.search.addEventListener("input", () => this.render());
    this.search.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.search.value) return;
      e.preventDefault(); // only the search ends, not the settings
      this.search.value = "";
      this.render();
    });
    const reset = make("button", "side-row", "Reset all settings…");
    reset.addEventListener("click", () => void this.resetAll());
    this.view.side.append(this.search, this.pages, reset);
  }

  open(settings: Settings, about: AboutInfo): void {
    this.settings = settings;
    this.about = about;
    this.fonts = null; // some may have been installed since
    this.search.value = "";
    this.render();
    this.view.open();
    this.pages.querySelector<HTMLElement>(".selected")?.focus({ preventScroll: true });
  }

  close(): void {
    this.view.close();
  }

  private render(): void {
    const query = this.search.value.trim();
    this.renderPages(query === "");
    this.syncs = [];
    const page = make("div", "settings-page");
    if (query) this.renderFound(page, query);
    else if (this.shown === "about") this.renderAbout(page);
    else this.renderPage(page, this.shown);
    this.view.main.replaceChildren(page);
    this.view.main.scrollTop = 0;
    this.sync();
  }

  private renderPages(isShown: boolean): void {
    const row = (page: SettingsPage | "about") => {
      const button = make("button", "side-row");
      const [icon, name] = page === "about" ? (["info", "About"] as const) : [page.icon, page.name];
      button.innerHTML = `${iconSvg(icon)}<span class="side-label">${name}</span>`;
      if (isShown && page === this.shown) {
        button.classList.add("selected");
        button.setAttribute("aria-current", "page");
      }
      button.addEventListener("click", () => {
        this.shown = page;
        this.search.value = "";
        this.render();
        this.pages.querySelector<HTMLElement>(".selected")?.focus();
      });
      return button;
    };
    this.pages.replaceChildren(...PAGES.map(row), row("about"));
  }

  /** The connection to GitHub has changed. */
  refreshGitHub(): void {
    if (this.view.isOpen && !this.search.value && this.shown !== "about" && this.shown.hasGitHub) this.render();
  }

  private renderPage(page: HTMLElement, { name, about, groups, hasSample, hasGitHub }: SettingsPage): void {
    page.append(make("h1", "settings-title", name));
    if (about) page.append(make("p", "settings-about", about));
    if (hasSample) {
      const text = make("div", "md-body sample-text");
      text.innerHTML = SAMPLE;
      const sample = make("div", "sample", text);
      sample.setAttribute("aria-hidden", "true");
      page.append(sample);
    }
    for (const group of groups) page.append(this.group(group.settings, group.title));
    if (hasGitHub) void this.cb.onGitHub().then((group) => group && page.append(group));
  }

  private renderFound(page: HTMLElement, query: string): void {
    const found = findSettings(query);
    page.append(make("h1", "settings-title", found.length ? "Found settings" : "Nothing found"));
    if (!found.length) page.append(make("p", "setting-help", `No setting has “${query}” in its name.`));
    for (const { page: from, settings } of found) page.append(this.group(settings, from.name));
  }

  private renderAbout(page: HTMLElement): void {
    const { version, vaultPath, configPath } = this.about;
    const facts = make("dl", "about-list");
    for (const [name, value] of [
      ["Version", version],
      ["Open vault", vaultPath ?? "None"],
      ["Settings are kept in", configPath ?? "—"],
    ]) {
      facts.append(make("dt", "", name), make("dd", "", value));
    }
    const logo = make("img", "about-logo");
    logo.src = "/icon.svg";
    logo.alt = "";
    page.append(
      logo,
      make("h1", "settings-title", "CreWrite"),
      make("p", "about-text", "Notes in plain Markdown files, in a folder that is yours."),
      facts,
      this.fontMakers(),
    );
  }

  /** Who made the fonts, with their license. It is long, so only when it is asked for. */
  private fontMakers(): HTMLElement {
    const text = make("pre", "license-text");
    const makers = make("details", "licenses", make("summary", "", "The fonts, their authors and license"), text);
    makers.addEventListener("toggle", async () => {
      if (!makers.open || text.textContent) return;
      text.textContent = (await import("./fontLicenses.ts")).fontLicenses();
    });
    return makers;
  }

  private group(settings: Setting[], title?: string): HTMLElement {
    const group = make("section", "settings-group");
    if (title) group.append(make("h2", "settings-group-title", title));
    group.append(...settings.map((setting) => this.setting(setting)));
    return group;
  }

  /** A setting, with a button to get its default back when it has another value. */
  private setting(setting: Setting): HTMLElement {
    if (setting.kind === "colors") return this.colors();
    const { key, label, help, works } = setting;
    const control = this.control(setting) as Control<unknown>;
    const isWide = setting.kind === "theme";
    const row = isWide
      ? make("div", "setting-wide", make("h2", "settings-group-title", label), control.el)
      : settingRow(label, control as Control<never>, help);
    if (isWide) control.el.setAttribute("aria-label", label);

    const reset = make("button", "setting-reset", "Reset");
    reset.type = "button";
    reset.title = "Go back to the default";
    reset.addEventListener("click", (e) => {
      e.preventDefault(); // the row is a label: the click isn't for its switch
      this.update({ [key]: DEFAULT_SETTINGS[key] });
      row.querySelector<HTMLElement>("input, select, .font-button")?.focus();
    });
    if (!isWide) control.el.before(reset);

    this.syncs.push(() => {
      const worksNow = works?.(this.settings) ?? true;
      control.set(this.settings[key]);
      control.enable(worksNow);
      row.classList.toggle("off", !worksNow);
      reset.hidden = !worksNow || this.settings[key] === DEFAULT_SETTINGS[key];
    });
    return row;
  }

  /** The colours of the theme that is on, each with its own reset. */
  private colors(): HTMLElement {
    const own = () => this.settings.colors[this.settings.theme] ?? {};
    const change = (key: ColorKey, color: string | undefined) => {
      const { [key]: _old, ...others } = own();
      this.changeColors(color === undefined ? others : { ...others, [key]: color });
    };

    const title = make("h2", "settings-group-title");
    const resetAll = make("button", "setting-reset", "Reset all");
    resetAll.type = "button";
    resetAll.title = "Go back to the colors of the theme";
    resetAll.addEventListener("click", () => this.changeColors({}));
    this.syncs.push(() => {
      title.textContent = `Colors of ${THEMES.find(({ value }) => value === this.settings.theme)?.label ?? "the theme"}`;
      resetAll.hidden = Object.keys(own()).length === 0;
    });

    const text = make("div", "md-body color-sample");
    text.innerHTML = COLOR_SAMPLE;
    text.setAttribute("aria-hidden", "true");

    const rows = COLORS.map(({ key, label, help = "" }) => {
      const control = colorControl(label, (color) => change(key, color));
      const row = settingRow(label, control as Control<never>, help || " ");
      const note = row.querySelector<HTMLElement>(".setting-help")!;
      const reset = make("button", "setting-reset", "Reset");
      reset.type = "button";
      reset.title = "Go back to the color of the theme";
      reset.addEventListener("click", () => {
        change(key, undefined);
        control.el.querySelector("input")?.focus();
      });
      control.el.before(reset);
      this.syncs.push(() => {
        const theme = themeColors(this.settings.theme);
        control.set(shownColor(key, theme, own()));
        reset.hidden = own()[key] === undefined;
        const isHard = isHardToRead(key, theme, own());
        note.textContent = isHard ? "Hard to read on this background." : help;
        note.hidden = !note.textContent;
        note.classList.toggle("warning", isHard);
      });
      return row;
    });
    return make("div", "colors", make("div", "colors-head", title, resetAll), text, ...rows);
  }

  private changeColors(own: NonNullable<Settings["colors"][Settings["theme"]]>): void {
    const { [this.settings.theme]: _old, ...others } = this.settings.colors;
    this.update({ colors: Object.keys(own).length ? { ...others, [this.settings.theme]: own } : others });
  }

  private control(setting: Exclude<Setting, { kind: "colors" }>): Control<never> {
    const onChange = (value: unknown) => this.update({ [setting.key]: value });
    switch (setting.kind) {
      case "theme":
        return themeTiles(onChange, (tiles) => {
          this.syncs.push(() => {
            for (const tile of tiles) applyColors(tile, tile.dataset.theme as Theme, this.settings.colors[tile.dataset.theme as Theme]);
          });
        }) as Control<never>;
      case "font": {
        const { key, label } = setting;
        const installed = () => (this.fonts ??= this.cb.onFonts());
        return fontButton({ key, label, installed, onTry: (font) => this.tryFont(key, font) }, onChange) as Control<never>;
      }
      default:
        return plainControl(setting, onChange);
    }
  }

  /** Show the piece of a note with another font, or with null as it is. */
  private tryFont(key: FontKey, font: string | null): void {
    const sample = this.view.main.querySelector<HTMLElement>(".sample-text");
    if (!sample) return;
    const settings = font === null ? this.settings : { ...this.settings, [key]: font };
    for (const [name, value] of Object.entries(fontVariables(settings))) sample.style.setProperty(name, value);
  }

  private update(change: Partial<Settings>): void {
    this.settings = { ...this.settings, ...change };
    this.view.main.querySelector(".sample-text")?.removeAttribute("style"); // as set from here on
    this.cb.onChange(this.settings);
    this.sync();
  }

  private sync(): void {
    for (const sync of this.syncs) sync();
  }

  private async resetAll(): Promise<void> {
    const ok = await confirmDialog({
      title: "Reset all settings?",
      message: "All of them go back to what they were when CreWrite was new. Your notes stay as they are.",
      confirmLabel: "Reset",
      danger: true,
    });
    if (ok) this.update(DEFAULT_SETTINGS);
  }
}

/** All themes, the light ones first, each drawn in its own colours. */
function themeTiles(onChange: (theme: Theme) => void, onDrawn: (windows: HTMLElement[]) => void): Control<Theme> {
  const windows: HTMLElement[] = [];
  const tiles = radios(
    "themes",
    THEMES.map((theme) => theme.value),
    (value) => {
      const window = make("span", "theme-window");
      window.dataset.theme = value;
      windows.push(window);
      window.innerHTML = `<span><i></i><i></i><i></i></span><span><i></i><i></i><i></i></span><span>Ag<i></i><i></i><i></i></span>`;
      return make("span", "theme-tile", window, THEMES.find((theme) => theme.value === value)!.label);
    },
    onChange,
  );
  onDrawn(windows);
  return tiles;
}

/** Opens the system's colour picker, and has the colour's code beside it, to type or copy. */
function colorControl(label: string, onChange: (color: string) => void): Control<string> {
  const well = make("input", "color-well");
  well.type = "color";
  well.setAttribute("aria-label", label);
  well.addEventListener("input", () => onChange(well.value));
  const code = make("input", "color-code");
  code.type = "text";
  code.maxLength = 7;
  code.spellcheck = false;
  code.setAttribute("aria-label", `${label}, code of the color`);
  code.addEventListener("input", () => {
    const color = code.value.length >= 6 ? readHex(code.value) : null; // three digits may be half of six
    if (color) onChange(color);
  });
  code.addEventListener("change", () => {
    const color = readHex(code.value);
    if (color) onChange(color);
    code.value = well.value;
  });
  return {
    el: make("span", "color-control", code, well),
    set: (color) => {
      if (well.value !== color) well.value = color;
      if (document.activeElement !== code) code.value = color;
    },
    enable: () => {},
  };
}
