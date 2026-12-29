import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { NoteSession } from "../src/noteSession.ts";
import { getState, setState } from "../src/store.ts";

/** A fake disk + editor. `save_note` in fs_ops.rs is the real version of `write`. */
function setup(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const env = {
    disk,
    text: "",
    conflict: false,
    writeError: null as unknown,
    /** Runs while a write is in progress. */
    duringWrite: null as (() => void) | null,
    session: null as unknown as NoteSession,
    open(path: string) {
      env.text = disk.get(path)!;
      env.session.open(path, env.text);
    },
    type(text: string) {
      env.text = text;
      setState({ dirty: true });
    },
    copies: () => [...disk.keys()].filter((p) => p.includes("copy")),
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
  env.session = new NoteSession({
    read: async (path) => {
      await tick();
      if (!disk.has(path)) throw { kind: "NotFound", message: path };
      return disk.get(path)!;
    },
    write: async (path, content, expected) => {
      await tick();
      env.duringWrite?.();
      env.duringWrite = null;
      if (env.writeError) throw env.writeError;
      const now = disk.get(path);
      if (expected !== null && now !== undefined && now !== expected && now !== content) {
        throw { kind: "Conflict", message: path };
      }
      disk.set(path, content);
    },
    writeCopy: async (path, content) => {
      await tick();
      disk.set(`${path} copy ${env.copies().length + 1}`, content);
    },
    getText: () => env.text,
    replaceText: (content) => (env.text = content),
    onSaved: () => {},
    onConflict: (active) => (env.conflict = active),
    onStatus: () => {},
    onError: () => {},
  });
  return env;
}

beforeEach(() => setState({ activePath: null, savedContent: "", dirty: false }));

test("leaving a note right after typing saves the edit", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("a edited");

  assert.equal(await env.session.leave(), true);
  assert.equal(env.disk.get("A"), "a edited");
  assert.equal(getState().dirty, false);
});

test("text typed while a save is running is saved too", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("one");
  env.duringWrite = () => env.type("one two");

  await env.session.save();
  assert.equal(env.disk.get("A"), "one");
  assert.equal(getState().dirty, true, "the newer text still counts as unsaved");

  await env.session.leave();
  assert.equal(env.disk.get("A"), "one two");
});

test("leaving is refused when the edits can't be written", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("a edited");
  env.writeError = { kind: "Io", message: "disk full" };

  assert.equal(await env.session.leave(), false);
  assert.equal(getState().dirty, true);
  assert.equal(env.text, "a edited");
});

test("autosave doesn't overwrite an outside change, even if no event arrived", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("mine");
  env.disk.set("A", "theirs");

  assert.equal(await env.session.save(), "conflict");
  assert.equal(env.disk.get("A"), "theirs");
  assert.equal(env.conflict, true);

  // Still paused on the next autosave.
  env.type("mine, more");
  assert.equal(await env.session.save(), "conflict");
  assert.equal(env.disk.get("A"), "theirs");
});

test("leaving with an unresolved conflict keeps both versions", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("mine");
  env.disk.set("A", "theirs");
  assert.equal(await env.session.syncFromDisk(), "conflict");

  assert.equal(await env.session.leave(), true);
  assert.equal(env.disk.get("A"), "theirs");
  assert.deepEqual(env.copies().map((p) => env.disk.get(p)), ["mine"]);
});

test("conflict choices: keep mine, use theirs, keep both", async () => {
  for (const choice of ["mine", "theirs", "both"]) {
    const env = setup({ A: "a" });
    env.open("A");
    env.type("mine");
    env.disk.set("A", "theirs");
    await env.session.syncFromDisk();

    if (choice === "mine") await env.session.keepMine();
    else await env.session.useDisk(choice === "both");

    const kept = choice === "mine" ? "mine" : "theirs";
    assert.equal(env.disk.get("A"), kept, choice);
    assert.equal(env.text, kept, choice);
    assert.equal(env.copies().length, choice === "both" ? 1 : 0, choice);
    assert.equal(env.conflict, false, choice);

    // Autosave works again.
    env.type("next");
    assert.equal(await env.session.save(), "saved", choice);
    assert.equal(env.disk.get("A"), "next", choice);
  }
});

test("our own save seen by the watcher is not a conflict", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("one");
  const saving = env.session.save();
  const seen = env.session.syncFromDisk(); // event arrives as the write lands…
  env.type("one two"); // …and the user keeps typing

  await saving;
  assert.equal(await seen, "unchanged");
  assert.equal(env.conflict, false);
  assert.equal(env.text, "one two");
});

test("an outside change is loaded when there are no unsaved edits", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.disk.set("A", "theirs");

  assert.equal(await env.session.syncFromDisk(), "reloaded");
  assert.equal(env.text, "theirs");
});

test("a note deleted outside closes only if nothing is unsaved", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.disk.delete("A");
  assert.equal(await env.session.syncFromDisk(), "removed");

  env.type("unsaved");
  assert.equal(await env.session.syncFromDisk(), "unchanged");
  await env.session.save();
  assert.equal(env.disk.get("A"), "unsaved");
});

test("a save queued behind a rename goes to the new path", async () => {
  const env = setup({ A: "a" });
  env.open("A");
  env.type("edited");
  const renaming = env.session.exclusive(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    env.disk.set("B", env.disk.get("A")!);
    env.disk.delete("A");
    setState({ activePath: "B" });
  });
  const saving = env.session.save();
  await env.session.idle();
  assert.equal(getState().activePath, "B", "idle() waits for the rename");
  await Promise.all([renaming, saving]);

  assert.equal(env.disk.get("B"), "edited");
  assert.equal(env.disk.has("A"), false);
});
