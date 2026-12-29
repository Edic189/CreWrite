// Where the cursor is in a note that is being written, for showing the markup there.

import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { searchPanelOpen } from "@codemirror/search";
import { ViewPlugin } from "@codemirror/view";

interface Cursor {
  /** Whether what is typed goes into the note. */
  isWriting: boolean;
  /** The mouse button is down. Until it's let go nothing is shown or hidden, or the text
   * would move away from under the pointer. */
  isHeld: boolean;
  /** Where the ends of the selection are, if the note is being written or searched. */
  places: readonly number[];
}

const setWriting = StateEffect.define<boolean>();
export const setHeld = StateEffect.define<boolean>();

export const cursor = StateField.define<Cursor>({
  create: () => ({ isWriting: false, isHeld: false, places: [] }),
  update(before, { state, docChanged, changes, effects }) {
    let { isWriting, isHeld, places } = before;
    for (const effect of effects) {
      if (effect.is(setWriting)) isWriting = effect.value;
      if (effect.is(setHeld)) isHeld = effect.value;
    }
    if (!isHeld) {
      const isUsed = isWriting || searchPanelOpen(state);
      places = isUsed ? state.selection.ranges.flatMap(({ anchor, head }) => [anchor, head]) : [];
    } else if (docChanged) {
      places = places.map((place) => changes.mapPos(place));
    }
    const isSame = places.length === before.places.length && places.every((place, i) => place === before.places[i]);
    if (isSame) places = before.places; // so that it can be compared
    return isSame && isWriting === before.isWriting && isHeld === before.isHeld ? before : { isWriting, isHeld, places };
  },
});

/** Notice when the note gets the focus or loses it. When the whole window does, it keeps
 * it: the markup would come and go with every look at another program. */
const noticeFocus = ViewPlugin.define(
  (view) => {
    const notice = () => {
      // Not at once: it may happen in the middle of an update.
      setTimeout(() => {
        const isWriting = view.root.activeElement === view.contentDOM;
        if (isWriting !== view.state.field(cursor).isWriting) view.dispatch({ effects: setWriting.of(isWriting) });
      });
    };
    notice();
    return { notice };
  },
  {
    eventObservers: {
      focus() {
        this.notice();
      },
      blur() {
        this.notice();
      },
    },
  },
);

export const cursorPlaces: Extension = [cursor, noticeFocus];
