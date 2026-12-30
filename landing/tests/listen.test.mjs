// The microphone (lib/listen.ts) with a recognition that behaves like Chrome on Android. The clock is not needed: every step is ours.
import { strict as assert } from "node:assert";
import { loadTs } from "./parity/load-ts.mjs";

const made = [];
globalThis.window = { SpeechRecognition: class {
  constructor() { made.push(this); this.calls = []; }
  start() { this.calls.push("start"); if (globalThis.busy) { globalThis.busy = false; throw new Error("InvalidStateError"); } }
  stop() { this.calls.push("stop"); }
  abort() { this.calls.push("abort"); }
  says(...parts) { this.onresult({ results: parts.map((p) => ({ isFinal: true, 0: { transcript: p } })) }); }
} };
const { canListen, goOn, listen, together } = await loadTs("listen");
let n = 0;
const t = (name, fn) => { made.length = 0; fn(); n++; console.log("✓", name); };
const begin = () => { const got = { texts: [], ended: [] }; got.ear = listen({ heard: (x) => got.texts.push(x), ended: (w) => got.ended.push(w) }); return got; };

t("what Android repeats is there once", () => {
  assert.equal(together(["נדו", "נדו ענבים", "נדו ענבים 60"]), "נדו ענבים 60");
  assert.equal(together(["נדו ענבים 60", " סליים 24"]), "נדו ענבים 60 סליים 24");
  assert.equal(together(["נדו ענבים 60", "נדו ענבים 60"]), "נדו ענבים 60");
  assert.equal(together(["כדור", "כדורסל 24"]), "כדור כדורסל 24", "another word, not the same one again");
  assert.equal(together(["", " "]), "");
});
t("a pause ends a line only when the line is whole", () => {
  assert.equal(goOn("נדו ענבים שישים", "סליים 24"), "נדו ענבים שישים\nסליים 24");
  assert.equal(goOn("נדו ענבים 2 קרטון", "סליים 24"), "נדו ענבים 2 קרטון\nסליים 24");
  assert.equal(goOn("נדו", "ענבים 60"), "נדו ענבים 60");
  assert.equal(goOn("שישים נדו", "ענבים"), "שישים נדו ענבים");
  assert.equal(goOn("נדו ענבים עשרים", "וארבע"), "נדו ענבים עשרים וארבע");
  assert.equal(goOn("היי אבי צריך", "נדו"), "היי אבי צריך נדו");
  assert.equal(goOn("", "נדו"), "נדו");
});
t("it goes on after a pause, and stops after two rounds of silence", () => {
  assert.equal(canListen(), true);
  const g = begin();
  assert.deepEqual([made[0].lang, made[0].interimResults, made[0].continuous], ["he-IL", true, false]);
  made[0].says("נדו"); made[0].says("נדו ענבים 60"); made[0].onend();
  assert.equal(made.length, 2);
  made[1].says("סליים 24"); made[1].onend();
  assert.equal(g.texts.at(-1), "נדו ענבים 60\nסליים 24");
  made[2].onerror({ error: "no-speech" }); made[2].onend();
  assert.deepEqual(g.ended, []);
  made[3].onend();
  assert.deepEqual([g.ended, made.length], [["done"], 4]);
});
t("he presses stop: what he said last still comes in, and then nothing", () => {
  const g = begin();
  made[0].says("נדו"); g.ear.stop();
  assert.deepEqual(made[0].calls, ["start", "stop"]);
  made[0].says("נדו ענבים"); made[0].onend();
  assert.deepEqual([g.texts, g.ended, made.length], [["נדו", "נדו ענבים"], ["done"], 1]);
  made[0].says("עוד");
  assert.equal(g.texts.length, 2);
});
t("refused, no network, no microphone: it says which, and does not try again", () => {
  for (const [error, why] of [["not-allowed", "refused"], ["service-not-allowed", "refused"], ["network", "network"], ["audio-capture", "missing"], ["language-not-supported", "missing"]]) {
    made.length = 0;
    const g = begin();
    made[0].onerror({ error }); made[0].onend();
    assert.deepEqual([g.ended, made.length], [[why], 1], error);
  }
});
t("he types: at once, and nothing comes any more", () => {
  const g = begin();
  made[0].says("נדו"); g.ear.drop(); made[0].says("נדו ענבים"); made[0].onend();
  assert.deepEqual([made[0].calls.at(-1), g.texts, g.ended, made.length], ["abort", ["נדו"], [], 1]);
});
console.log(`\n${n} listen tests passed`);
