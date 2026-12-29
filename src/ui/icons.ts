// The app's icons: lines on a 24 × 24 grid, in the colour of the text around them.

const SHAPES = {
  arrow: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
  book: '<path d="M12 7.500V20"/><path d="M3 5h6a3 3 0 0 1 3 3 3 3 0 0 1 3-3h6v13h-7a2 2 0 0 0-2 2 2 2 0 0 0-2-2H3z"/>',
  calendar: '<rect x="3.500" y="5" width="17" height="15.500" rx="2.500"/><path d="M3.500 10h17M8 3v4M16 3v4"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  code: '<path d="M8.500 7L3.500 12l5 5M15.500 7l5 5-5 5"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  export: '<path d="M12 15V4M8 7.500L12 3.500l4 4"/><path d="M7 11H5.500v9h13v-9H17"/>',
  fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  folder:
    '<path d="M3 6.500A1.500 1.500 0 0 1 4.500 5H9l2 2.500h8.500A1.500 1.500 0 0 1 21 9v8.500a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500z"/>',
  forward: '<path d="M9 6l6 6-6 6"/>',
  git: '<circle cx="6" cy="5.500" r="2.300"/><circle cx="6" cy="18.500" r="2.300"/><circle cx="18" cy="8" r="2.300"/><path d="M6 8v8M18 10.500c0 4-6 3.500-11 6"/>',
  graph:
    '<circle cx="6" cy="7" r="2.500"/><circle cx="18" cy="9" r="2.500"/><circle cx="10" cy="18" r="2.500"/><path d="M8.500 7.400l7 1.200M7 9.300l2.200 6.300M16.200 10.900l-4.500 5.300"/>',
  grip: '<path d="M9 6v.01M9 12v.01M9 18v.01M15 6v.01M15 12v.01M15 18v.01"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5M12 8v.01"/>',
  link: '<path d="M10 13a4.500 4.500 0 0 0 6.800.5l3-3a4.500 4.500 0 0 0-6.400-6.400L12 5.500"/><path d="M14 11a4.500 4.500 0 0 0-6.800-.5l-3 3a4.500 4.500 0 0 0 6.400 6.400L12 18.500"/>',
  lists: '<rect x="3" y="4" width="18" height="16" rx="2.500"/><path d="M9 4v16"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  minus: '<path d="M5 12h14"/>',
  more: '<circle cx="5.500" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="18.500" cy="12" r="1"/>',
  newNote: '<path d="M12 20h9"/><path d="M16.500 3.500a2.100 2.100 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  notes: '<path d="M8 6h12M8 12h12M8 18h12M4 6v.01M4 12v.01M4 18v.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  redo: '<path d="M15 5l4 4-4 4"/><path d="M19 9H10a5 5 0 0 0 0 10h4"/>',
  settings: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.500" cy="7" r="2.300"/><circle cx="8.500" cy="17" r="2.300"/>',
  tag: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
  task: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 12.200l2.800 2.800L16 9.500"/>',
  text: '<path d="M3.500 18L8.500 6l5 12M5.200 14h6.600"/><circle cx="17.500" cy="15" r="3"/><path d="M20.500 12v6"/>',
  theme: '<circle cx="12" cy="12" r="8.500"/><path d="M12 3.500v17a8.500 8.500 0 0 0 0-17z" fill="currentColor"/>',
  trash: '<path d="M4 7h16M9.500 7V4.500h5V7M6 7l1 13h10l1-13M10 11v5.500M14 11v5.500"/>',
  undo: '<path d="M9 5L5 9l4 4"/><path d="M5 9h9a5 5 0 0 1 0 10h-4"/>',
} as const;

export type IconName = keyof typeof SHAPES;

/** Markup of an icon. CSS sizes it by `.icon`. */
export function iconSvg(name: IconName): string {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${SHAPES[name]}</svg>`;
}
