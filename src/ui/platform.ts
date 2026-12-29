// What is different on a Mac, and on Android.

export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

export const isAndroid = typeof navigator !== "undefined" && /Android/.test(navigator.userAgent);

/** How a shortcut is written here: "N" is ⌘N or Ctrl+N. */
export const keys = (key: string): string => (isMac ? `⌘${key}` : `Ctrl+${key}`);

/** Whether a press is the start of a right click, which on a Mac can be a click with Ctrl. */
export const isMenuClick = ({ button, ctrlKey }: MouseEvent): boolean => button === 2 || (isMac && button === 0 && ctrlKey);
