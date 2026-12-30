// What is different where only one of the three areas fits: on a phone. The list of notes
// is the first screen, the folders slide over it from the left, and an open note takes all
// of the screen. How that looks is at the end of `styles.css`.

/** The same as in the styles. A phone on its side is wide, but there is no height for more. */
const PHONE = "(max-width: 640px), (max-height: 480px) and (pointer: coarse)";
const phone = typeof matchMedia === "undefined" ? null : matchMedia(PHONE);

export const isPhone = (): boolean => phone?.matches ?? false;

/** Whether something was done with a finger. Holding it down in a text is for selecting,
 * and the system shows its own menu then. */
export const isTouch = (e: Event): boolean => (e as Partial<PointerEvent>).pointerType === "touch";

/** Whether fingers are what this screen is mostly used with. */
export const isTouchScreen = (): boolean => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

/** Which of the areas a phone shows. Elsewhere this changes nothing. */
export class Screens {
  private layout: HTMLElement;

  constructor(layout: HTMLElement, shade: HTMLElement) {
    this.layout = layout;
    shade.addEventListener("click", () => this.closeFolders());
  }

  /** A vault has been opened. The list is there at once, without moving in. */
  start(): void {
    const { classList } = this.layout;
    classList.add("still");
    classList.remove("no-vault");
    void this.layout.offsetWidth; // the styles are worked out now
    classList.remove("still");
  }

  openFolders(): void {
    this.layout.classList.add("folders-open");
  }

  closeFolders(): void {
    this.layout.classList.remove("folders-open");
  }

  showNote(): void {
    this.closeFolders();
    this.layout.classList.add("note-open");
  }

  showList(): void {
    this.closeFolders();
    this.layout.classList.remove("note-open");
    // The keyboard would stay on the screen.
    if (isPhone() && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  /** Go to the screen before this one. False on the first one. */
  back(): boolean {
    const { classList } = this.layout;
    if (classList.contains("folders-open")) this.closeFolders();
    else if (classList.contains("note-open")) this.showList();
    else return false;
    return true;
  }
}
