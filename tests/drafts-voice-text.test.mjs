// node --test tests/drafts-voice-text.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  audioName, checkMessages, clean, hasBannedWord, minutesLabel, normalise, planText, redact, splitText,
} from "../supabase/functions/drafts-bot-webhook/text.mjs";

test("clean removes long dashes, exclamation marks and emoji", () => {
  const s = clean("Рынок растёт — это факт! Что дальше?! Ждём – и смотрим 🚀\n\n\n\nКонец!!");
  assert.equal(/[—–!]/.test(s), false);
  assert.equal(s.includes("🚀"), false);
  assert.equal(s.includes("Что дальше?"), true);
  assert.equal(s.includes("\n\n\n"), false);
});

test("banned word is detected in any form", () => {
  assert.equal(hasBannedWord("Сигналы по рынку"), true);
  assert.equal(hasBannedWord("buy signal"), true);
  assert.equal(hasBannedWord("Сделки команды"), false);
});

test("normalise tolerates broken model output", () => {
  assert.deepEqual(normalise(null), { post: "", plan: [], check: [], flags: [] });
  const n = normalise({ post_text: "Текст — пост!", plan: ["один", 2, ""], check: [{ item: "NVDA", heard: "энвидиа" }, {}], flags: "x" });
  assert.equal(n.post, "Текст - пост.");
  assert.deepEqual(n.plan, ["один"]);
  assert.equal(n.check.length, 1);
  assert.deepEqual(n.flags, []);
});

test("normalise warns when the banned word survives", () => {
  const n = normalise({ post_text: "Это сигнал к покупке", plan: [], check: [], flags: [] });
  assert.equal(n.flags.length, 1);
  assert.equal(hasBannedWord(n.flags[0]), false);
});

test("check messages stay within the Telegram limit and escape HTML", () => {
  const long = "Слово <b>тест</b> & проверка. ".repeat(400);
  const msgs = checkMessages({ check: [{ item: "BTC", heard: "биткоин <70", note: "" }], flags: ["обрыв"], transcript: long, meta: "2 мин" });
  assert.ok(msgs.length > 1);
  for (const m of msgs) assert.ok(m.length <= 4096);
  assert.ok(msgs[0].includes("&lt;70"));
  assert.ok(msgs.at(-1).includes("2 мин"));
  const short = checkMessages({ check: [], flags: [], transcript: "Коротко.", meta: "" });
  assert.equal(short.length, 1);
  assert.ok(short[0].includes("<blockquote expandable>Коротко.</blockquote>"));
});

test("splitText keeps every part under the limit and loses nothing", () => {
  const s = Array.from({ length: 300 }, (_, i) => `Предложение номер ${i}.`).join(" ");
  const parts = splitText(s, 500);
  for (const p of parts) assert.ok(p.length <= 500);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), s);
});

test("helpers", () => {
  assert.deepEqual(audioName("voice/file_12.oga", "audio/ogg"), { name: "note.ogg", type: "audio/ogg" });
  assert.equal(audioName("music/a.mp3", "audio/mpeg").name, "note.mp3");
  assert.equal(audioName("", "audio/ogg").name, "note.ogg");
  assert.equal(minutesLabel(45), "45 сек");
  assert.equal(minutesLabel(144), "2,4 мин");
  assert.equal(planText(["а", "б"]).split("\n").length, 4);
  assert.equal(redact("Incorrect API key provided: sk-proj-abc123456789").includes("abc123"), false);
});
