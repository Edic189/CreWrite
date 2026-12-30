// The window on Android. The app is drawn on all of the screen, also under the system's bars,
// so the styles have to know how high these are, and the system what colour is under them.
// The other side of this is `MainActivity.kt`.

interface AndroidWindow {
  /** The heights of the bars above and below, with a space between. */
  bars(): string;
  setLook(red: number, green: number, blue: number, isDark: boolean): void;
  leave(): void;
}

declare global {
  interface Window {
    AndroidWindow?: AndroidWindow;
    /** Called when the heights change: with the keyboard, or when the phone is turned. */
    onAndroidBars?: (bars: string) => void;
  }
}

const { style } = document.documentElement;

export function followAndroidBars(): void {
  if (!window.AndroidWindow) return;
  window.onAndroidBars = (bars) => {
    const [top, bottom] = bars.split(" ");
    style.setProperty("--top", `${top}px`);
    style.setProperty("--bottom", `${bottom}px`);
  };
  window.onAndroidBars(window.AndroidWindow.bars());
}

/** The back button has nothing left to go back from. */
export const leaveAndroidWindow = (): void => window.AndroidWindow?.leave();

/** The theme has changed. */
export function tellAndroidLook(): void {
  if (!window.AndroidWindow) return;
  const { backgroundColor, colorScheme } = getComputedStyle(document.body);
  const [red, green, blue] = backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
  if (blue !== undefined) window.AndroidWindow.setLook(red, green, blue, colorScheme.includes("dark"));
}
