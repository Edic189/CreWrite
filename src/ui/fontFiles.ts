// The files of the fonts in `fonts.ts`: every font package that is installed, upright and
// italic. `vite.config.ts` leaves out the scripts that the app has no use for. A file is
// read when something is written in its font.

import.meta.glob(
  ["/node_modules/@fontsource-variable/*/wght.css", "/node_modules/@fontsource-variable/*/wght-italic.css"],
  { eager: true },
);
