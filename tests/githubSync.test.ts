import assert from "node:assert/strict";
import { test } from "node:test";

import { ClashChoice, linesAround } from "../src/clashChoice.ts";
import { GitHubSync, type SyncDeps } from "../src/githubSync.ts";
import type { Clashes, ClashPiece, SyncOutcome } from "../src/types.ts";

const same = (got: number): SyncOutcome => ({ kind: "same", got });
const settled = (text: string): ClashPiece => ({ kind: "settled", text });
const clash = (ours: string, theirs: string): ClashPiece => ({ kind: "clash", ours, theirs });
const twoVersions: Clashes = {
  ours: "o1",
  theirs: "t1",
  files: [
    { path: "A.md", pieces: [settled("x\n"), clash("a\n", "b\n"), settled("y\n"), clash("c\n", "d\n")] },
    { path: "B.md", pieces: [clash("e", "f")] },
  ],
};

/** A GitHub that does what it is told, and writes down what it was asked. */
function setup(replies: Partial<Record<"look" | "take" | "send", unknown[]>>) {
  const log: string[] = [];
  const reply = (what: "look" | "take" | "send") => async () => {
    log.push(what);
    await new Promise((resolve) => setTimeout(resolve, 1));
    const next = replies[what]!.shift();
    if (next && typeof next === "object" && "error" in next) throw (next as { error: unknown }).error;
    return next as never;
  };
  let pauses = true;
  const deps: SyncDeps = {
    look: reply("look"),
    take: async (answer) => {
      if (answer) log.push(`answer ${answer.files.map((file) => file.picks.join()).join(" ")}`);
      return reply("take")();
    },
    send: reply("send"),
    inPause: (change) => (pauses ? change() : Promise.resolve(null)),
    onTaken: (files) => void log.push(`${files} files`),
    onChange: () => log.push(sync.state),
  };
  const sync: GitHubSync = new GitHubSync(deps);
  return { sync, log, typeOn: () => (pauses = false) };
}

test("what is new is taken before anything is sent", async () => {
  const { sync, log } = setup({ look: [false, true], take: [same(2)], send: [0, 1] });
  await sync.run();
  assert.deepEqual(log.splice(0), ["busy", "look", "send", "rest"]);
  await sync.run();
  assert.deepEqual(log, ["busy", "look", "take", "2 files", "send", "rest"]);
  assert.ok(sync.doneAt > 0);
});

test("another computer can be faster, but not forever", async () => {
  const quick = setup({ look: [false, true], take: [same(0)], send: [null, 1] });
  await quick.sync.run();
  assert.equal(quick.sync.state, "rest");
  const never = setup({ look: [true, true, true, true], take: [same(1), same(1), same(1), same(1)], send: [null, null, null, null] });
  await never.sync.run();
  assert.equal(never.sync.state, "failed");
});

test("it runs once more after what was asked for meanwhile", async () => {
  const { sync, log } = setup({ look: [false, false], send: [0, 1] });
  await Promise.all([sync.run(), sync.run(), sync.run()]);
  assert.equal(log.filter((what) => what === "look").length, 2);
});

test("while the user types, nothing changes under them", async () => {
  const { sync, log, typeOn } = setup({ look: [true] });
  typeOn();
  await sync.run();
  assert.deepEqual(log, ["busy", "look", "rest"]);
  assert.equal(sync.doneAt, 0);
});

test("problems are told apart", async () => {
  const errors = [{ kind: "Offline" }, { kind: "SignedOut" }, { kind: "GitHub", message: "No room" }].map((error) => ({ error }));
  const { sync } = setup({ look: errors });
  for (const state of ["offline", "signedOut", "failed"]) {
    await sync.run();
    assert.equal(sync.state, state);
  }
  assert.equal(sync.problem, "No room");
});

test("another vault ends what still runs for the last one", async () => {
  const { sync, log } = setup({ look: [true, false], take: [same(1)], send: [1] });
  const running = sync.run();
  sync.reset();
  await running;
  assert.deepEqual(log, ["busy", "look", "rest"]);
  await sync.run(); // and the new one has its own turn
  assert.equal(log.at(-1), "rest");
});

test("choices go back with the versions they are about", async () => {
  const newer: Clashes = { ours: "o1", theirs: "t2", files: [{ path: "A.md", pieces: [clash("new", "one"), clash("c\n", "d\n")] }] };
  const { sync, log } = setup({
    look: [true],
    take: [{ kind: "clashes", ...twoVersions }, { kind: "clashes", ...newer }, same(1)],
    send: [2],
  });
  await sync.run();
  assert.equal(sync.state, "clashes");
  const choice = new ClashChoice(sync.clashes!);
  assert.deepEqual([choice.left(0), choice.left(1), choice.isDone], [2, 1, false]);
  choice.files[0].picks[0] = "ours";
  choice.files[0].picks[1] = "both";
  choice.files[1].picks[0] = "theirs";
  assert.ok(choice.isDone);
  assert.deepEqual(choice.answer(), {
    ours: "o1",
    theirs: "t1",
    files: [{ path: "A.md", picks: ["ours", "both"] }, { path: "B.md", picks: ["theirs"] }],
  });

  // Something new has come meanwhile: only that has to be chosen.
  assert.equal(await sync.settle(choice.answer()), false);
  const again = new ClashChoice(sync.clashes!, choice);
  assert.deepEqual(again.files[0].picks, [null, "both"]);
  again.files[0].picks[0] = "theirs";
  assert.equal(await sync.settle(again.answer()), true);
  assert.deepEqual([sync.state, sync.clashes], ["rest", null]);
  assert.ok(log.includes("answer theirs,both"));
});

test("only the lines near a choice are shown", () => {
  const text = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
  assert.deepEqual(linesAround(text, false, false), ["1", "2", "3", null, "7", "8", "9"]);
  assert.deepEqual(linesAround(text, true, false), [null, "7", "8", "9"]);
  assert.deepEqual(linesAround(text, false, true), ["1", "2", "3", null]);
  assert.deepEqual(linesAround("1\n2\n3\n4\n5\n6\n7", false, false).length, 7); // one line isn't worth hiding
});
