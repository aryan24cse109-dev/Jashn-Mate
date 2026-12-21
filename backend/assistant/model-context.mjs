import { HttpError } from "../shared/http.mjs";

const inputBytes = 5900;

export function clipContext(value, bytes) {
  if (typeof value !== "string" || Buffer.byteLength(value) <= bytes) return value;
  return Buffer.from(value).subarray(0, bytes - 3).toString("utf8").replace(/\uFFFD$/, "") + "…";
}

export function compactContext(fields) {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key,
    Array.isArray(value) ? value.slice(0, 4).map((entry) => typeof entry === "string"
      ? clipContext(entry, 130) : undefined).filter(Boolean)
      : clipContext(value, ["notes", "description"].includes(key) ? 350 : 160),
  ]));
}

// Keep the new question and verified context whole. Admit optional evidence and recent
// answers only when there is room for them. Persisted conversations are unchanged.
export function planningInput(required, { history = [], ...optional } = {}) {
  const input = { ...required, conversation: [] };
  const fits = (data) => Buffer.byteLength(JSON.stringify(data)) <= inputBytes;
  if (!fits(input)) throw new HttpError(422, "AI_INPUT_TOO_LARGE",
    "This request and its event context are too large. Shorten the message and try again.");

  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined && fits({ ...input, [key]: value })) input[key] = value;
  }
  const conversation = [];
  for (const { question, text } of history.slice(-4).reverse()) {
    const entry = { question: clipContext(question, 270), answer: clipContext(text, 520) };
    if (!fits({ ...input, conversation: [entry, ...conversation] })) break;
    conversation.unshift(entry);
  }
  if (conversation.length) input.conversation = conversation;
  return JSON.stringify(input);
}
