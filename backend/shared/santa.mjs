// Secret Santa rules shared by the Lambda handler (backend/santa) and the local demo workspace.
// Pure functions only: no AWS clients, so the browser can run the same rules in demo mode.
import { z } from "zod";

export class SantaError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code, message) => { throw new SantaError(status, code, message); };

export const MAX_PARTICIPANTS = 50;
const MAX_QUESTIONS = 200;
const MAX_ANNOUNCEMENTS = 50;
const MAX_THANKS = 100;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const codePattern = /^[A-HJ-NP-Z2-9]{6}$/;
export const giftStatusKeys = ["not-started", "planned", "purchased", "wrapped", "delivered"];
export const eventTypes = ["Friends", "Family", "College", "Office", "Custom"];

const text = (max) => z.string().trim().max(max);
const date = z.union([z.literal(""), z.iso.date()]);
const personId = z.string().regex(/^[a-z0-9-]{1,40}$/, "Use a valid participant ID.");
const email = z.union([z.literal(""), z.email("Enter a valid email.").max(254)]).transform((value) => value.toLowerCase());
const money = z.number().min(0).max(10_000_000);

export const wishlistSchema = z.strictObject({
  interests: text(300), colours: text(300), categories: text(300), dislikes: text(300), links: text(600), notes: text(600),
});
const dates = z.strictObject({ open: date, close: date, reveal: date, exchange: date });
const invitee = z.strictObject({ id: personId, name: text(80).min(1, "Enter a name."), email });

export const createSchema = z.strictObject({
  requestId: z.uuid().optional(),
  organiserName: text(80),
  name: text(120).min(1, "Give the event a name."),
  type: z.enum(eventTypes), description: text(1000), theme: text(80), dates,
  mode: z.enum(["physical", "virtual"]),
  budgetMin: money, budgetMax: money, giftTheme: text(120),
  giftKind: z.enum(["either", "handmade", "purchased"]), restrictions: text(500),
  delivery: z.enum(["in-person", "shipping"]),
  limit: z.int().min(3).max(MAX_PARTICIPANTS),
  rules: z.strictObject({
    avoidPrevious: z.boolean(), allowLate: z.boolean(),
    exclusions: z.array(z.tuple([personId, personId])).max(200),
  }),
  participants: z.array(invitee).max(MAX_PARTICIPANTS),
}).refine((value) => value.budgetMax >= value.budgetMin, "The maximum budget must be at least the minimum.");

const settingsPatch = z.strictObject({
  name: text(120).min(1, "Give the event a name.").optional(), giftTheme: text(120).optional(),
  budgetMin: money.optional(), budgetMax: money.optional(), restrictions: text(500).optional(),
  limit: z.int().min(3).max(MAX_PARTICIPANTS).optional(), allowLate: z.boolean().optional(),
  dates: dates.optional(), revealMode: z.enum(["", "manual", "digital"]).optional(),
});

export const actionSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("settings"), patch: settingsPatch }),
  z.strictObject({ action: z.literal("addParticipant"), name: text(80).min(1, "Enter a name."), email }),
  z.strictObject({ action: z.literal("removeParticipant"), participantId: personId }),
  z.strictObject({ action: z.literal("draw") }),
  z.strictObject({ action: z.literal("startReveal") }),
  z.strictObject({ action: z.literal("complete") }),
  z.strictObject({ action: z.literal("announce"), text: text(500).min(1, "Write an announcement.") }),
  z.strictObject({ action: z.literal("updateMe"), wishlist: wishlistSchema.optional(), giftStatus: z.enum(giftStatusKeys).optional() }),
  z.strictObject({ action: z.literal("ask"), text: text(200).min(1, "Write a question.") }),
  z.strictObject({ action: z.literal("answer"), questionId: z.uuid(), text: text(300) }),
  z.strictObject({ action: z.literal("thank"), text: text(500).min(1, "Write a message.") }),
]);

export const joinSchema = z.strictObject({ name: text(80).min(1, "Enter your name."), email: z.email("Enter a valid email.").max(254) });

export function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) fail(422, "VALIDATION_ERROR", result.error.issues[0]?.message ?? "Check the supplied fields.");
  return result.data;
}

function randomIndex(n) {
  const values = new Uint32Array(1);
  globalThis.crypto.getRandomValues(values);
  return values[0] % n;
}

function shuffle(list) {
  const items = [...list];
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[randomIndex(CODE_CHARS.length)]).join("");
const newPersonId = () => globalThis.crypto.randomUUID();
const blankWishlist = () => ({ interests: "", colours: "", categories: "", dislikes: "", links: "", notes: "" });
const isDrawn = (doc) => ["drawn", "revealed", "completed"].includes(doc.status);
const isRevealed = (doc) => ["revealed", "completed"].includes(doc.status) && doc.revealMode === "digital";

export function createExchange(input, { ownerId, id, code, now }) {
  const ids = new Set(input.participants.map((p) => p.id));
  if (ids.size !== input.participants.length) fail(422, "VALIDATION_ERROR", "Each participant needs a unique ID.");
  const emails = input.participants.map((p) => p.email).filter(Boolean);
  if (new Set(emails).size !== emails.length) fail(422, "VALIDATION_ERROR", "Each email can only be invited once.");
  if (input.participants.length > input.limit) fail(422, "VALIDATION_ERROR", "There are more participants than the limit allows.");
  if (input.rules.exclusions.some(([a, b]) => a === b || !ids.has(a) || !ids.has(b))) {
    fail(422, "VALIDATION_ERROR", "Each exclusion pair must name two different participants.");
  }
  const { organiserName, participants, rules, requestId: _requestId, ...settings } = input;
  return {
    ...settings, id, code, status: "open", organiserId: ownerId, organiser: organiserName || "Event organiser",
    createdAt: now, updatedAt: now,
    rules: { noSelf: true, ...rules },
    participants: participants.map((p) => ({ ...p, userId: null, joined: false, wishlist: blankWishlist(), giftStatus: "not-started" })),
    assignments: {}, previous: {}, questions: [], announcements: [], revealMode: "", thanks: [],
  };
}

/** A random assignment honouring exclusions (both ways) and, optionally, last time's matches. */
export function drawNames(doc) {
  const people = doc.participants.map((p) => p.id);
  if (people.length < 3) fail(422, "TOO_FEW_PARTICIPANTS", "Add at least 3 participants before drawing.");
  const banned = new Set();
  for (const [a, b] of doc.rules.exclusions) { banned.add(a + ">" + b); banned.add(b + ">" + a); }
  if (doc.rules.avoidPrevious) for (const [giver, receiver] of Object.entries(doc.status === "drawn" ? doc.assignments : doc.previous ?? {})) banned.add(giver + ">" + receiver);
  const allowed = (giver, receiver) => giver !== receiver && !banned.has(giver + ">" + receiver);
  const receivers = new Map();
  const options = new Map(people.map((giver) => [giver, shuffle(people.filter((receiver) => allowed(giver, receiver)))]));
  function assign(giver, seen) {
    for (const receiver of options.get(giver)) {
      if (seen.has(receiver)) continue;
      seen.add(receiver);
      if (receivers.has(receiver) && !assign(receivers.get(receiver), seen)) continue;
      receivers.set(receiver, giver);
      return true;
    }
    return false;
  }
  for (const giver of shuffle(people)) {
    if (!assign(giver, new Set())) {
      fail(422, "NO_VALID_DRAW", "These exclusion rules leave no valid draw. Remove an exclusion pair and try again.");
    }
  }
  return Object.fromEntries(Array.from(receivers, ([receiver, giver]) => [giver, receiver]));
}

export function roleOf(doc, viewerId) {
  const me = doc.participants.find((p) => p.userId === viewerId) ?? null;
  return { organiser: doc.organiserId === viewerId, me };
}

const settingsOf = ({ participants, assignments, previous, questions, announcements, thanks, organiserId, rules, ...settings }) => settings;

/** What one person may see. Assignments stay hidden from everyone but the giver until a digital reveal. */
export function viewFor(doc, viewerId) {
  const { organiser, me } = roleOf(doc, viewerId);
  if (!organiser && !me) fail(404, "SANTA_NOT_FOUND", "This Secret Santa was not found.");
  const drawn = isDrawn(doc);
  const revealed = isRevealed(doc);
  const recipientId = me && drawn ? doc.assignments[me.id] : null;
  const santaId = me && revealed ? Object.keys(doc.assignments).find((giver) => doc.assignments[giver] === me.id) : null;
  const assignments = revealed && organiser ? { ...doc.assignments }
    : { ...(recipientId && { [me.id]: recipientId }), ...(santaId && { [santaId]: me.id }) };
  return {
    ...settingsOf(doc),
    rules: organiser ? doc.rules : { allowLate: doc.rules.allowLate, exclusions: [] },
    role: { organiser, participantId: me?.id ?? null },
    participants: doc.participants.map((p) => ({
      id: p.id, name: p.name, joined: p.joined,
      ...(organiser && { email: p.email, giftStatus: p.giftStatus }),
      ...(p.id === me?.id && { email: p.email, giftStatus: p.giftStatus }),
      wishlist: p.id === me?.id || p.id === recipientId ? p.wishlist : blankWishlist(),
    })),
    assignments,
    questions: me ? doc.questions.filter((q) => q.fromId === me.id || q.toId === me.id)
      .map((q) => ({ ...q, fromId: q.fromId === me.id ? me.id : null })) : [],
    thanks: me ? doc.thanks.filter((t) => t.to === me.id || t.from === me.id) : [],
    thanksCount: doc.thanks.length,
    announcements: doc.announcements,
  };
}

export function summaryFor(doc, viewerId) {
  const { organiser, me } = roleOf(doc, viewerId);
  return {
    id: doc.id, name: doc.name, status: doc.status, code: doc.code, participants: doc.participants.length,
    exchange: doc.dates.exchange, role: { organiser, participantId: me?.id ?? null },
  };
}

function closedReason(doc, today) {
  if (doc.status !== "open") return "Registration is closed because names are already drawn.";
  if (doc.dates.open && today < doc.dates.open) return "Registration opens on " + doc.dates.open + ".";
  if (doc.dates.close && doc.dates.close < today && !doc.rules.allowLate) return "Registration closed on " + doc.dates.close + ".";
  return "";
}

/** The public details someone with the code sees before joining. */
export function previewOf(doc, viewerId, today) {
  const { me } = roleOf(doc, viewerId);
  return {
    id: doc.id, code: doc.code, name: doc.name, organiser: doc.organiser, budgetMin: doc.budgetMin, budgetMax: doc.budgetMax,
    dates: doc.dates, giftKind: doc.giftKind, delivery: doc.delivery, restrictions: doc.restrictions,
    joined: Boolean(me), closedReason: me ? "" : closedReason(doc, today),
  };
}

/** Join, or claim the invitation sent to this email. Returns the participant ID; joining twice is harmless. */
export function join(doc, viewerId, input, today) {
  const existing = roleOf(doc, viewerId).me;
  if (existing) return existing.id;
  const invited = doc.participants.find((p) => p.email && p.email === input.email.toLowerCase());
  if (invited?.userId) fail(409, "ALREADY_CLAIMED", "Someone has already joined with this email. Ask your organiser.");
  const reason = closedReason(doc, today);
  if (reason) fail(409, "REGISTRATION_CLOSED", reason);
  if (invited) {
    Object.assign(invited, { userId: viewerId, joined: true, name: input.name });
    return invited.id;
  }
  if (doc.participants.length >= doc.limit) fail(409, "EVENT_FULL", "This event is full.");
  const person = {
    id: newPersonId(), name: input.name, email: input.email.toLowerCase(), userId: viewerId, joined: true,
    wishlist: blankWishlist(), giftStatus: "not-started",
  };
  doc.participants.push(person);
  return person.id;
}

const organiserOnly = new Set(["settings", "addParticipant", "removeParticipant", "draw", "startReveal", "complete", "announce"]);

/** Applies one action in place. The caller saves the document with a version check. */
export function applyAction(doc, viewerId, input, now) {
  const { organiser, me } = roleOf(doc, viewerId);
  if (!organiser && !me) fail(404, "SANTA_NOT_FOUND", "This Secret Santa was not found.");
  if (organiserOnly.has(input.action) && !organiser) fail(403, "ORGANISER_ONLY", "Only the organiser can do this.");
  if (!organiserOnly.has(input.action) && !me) fail(403, "PARTICIPANT_ONLY", "Join this Secret Santa first.");
  const drawn = isDrawn(doc);
  const clearDraw = () => {
    doc.previous = doc.assignments;
    doc.assignments = {};
    doc.status = "open";
    doc.revealMode = "";
    doc.questions = [];
    for (const participant of doc.participants) participant.giftStatus = "not-started";
  };

  switch (input.action) {
    case "settings": {
      const { allowLate, ...patch } = input.patch;
      const next = { budgetMin: doc.budgetMin, budgetMax: doc.budgetMax, ...patch };
      if (next.budgetMax < next.budgetMin) fail(422, "VALIDATION_ERROR", "The maximum budget must be at least the minimum.");
      if (patch.limit !== undefined && patch.limit < doc.participants.length) {
        fail(422, "VALIDATION_ERROR", "The limit cannot be lower than the number of participants.");
      }
      if (patch.revealMode !== undefined && doc.status !== "drawn") fail(409, "WRONG_STAGE", "Choose the reveal mode after the draw.");
      Object.assign(doc, patch);
      if (allowLate !== undefined) doc.rules = { ...doc.rules, allowLate };
      break;
    }
    case "addParticipant": {
      if (["revealed", "completed"].includes(doc.status)) fail(409, "WRONG_STAGE", "Participants cannot change after the reveal.");
      if (doc.status !== "open" && !doc.rules.allowLate) fail(409, "REGISTRATION_CLOSED", "Registration is closed.");
      if (doc.participants.length >= doc.limit) fail(409, "EVENT_FULL", "This event is full.");
      if (input.email && doc.participants.some((p) => p.email === input.email)) fail(409, "DUPLICATE_EMAIL", "This email is already invited.");
      doc.participants.push({
        id: newPersonId(), name: input.name, email: input.email, userId: null, joined: false,
        wishlist: blankWishlist(), giftStatus: "not-started",
      });
      if (drawn) clearDraw();
      break;
    }
    case "removeParticipant": {
      if (["revealed", "completed"].includes(doc.status)) fail(409, "WRONG_STAGE", "Participants cannot change after the reveal.");
      if (!doc.participants.some((p) => p.id === input.participantId)) fail(404, "PARTICIPANT_NOT_FOUND", "This participant was not found.");
      doc.participants = doc.participants.filter((p) => p.id !== input.participantId);
      doc.rules = { ...doc.rules, exclusions: doc.rules.exclusions.filter((pair) => !pair.includes(input.participantId)) };
      doc.questions = doc.questions.filter((q) => q.fromId !== input.participantId && q.toId !== input.participantId);
      if (drawn) clearDraw();
      break;
    }
    case "draw": {
      if (!["open", "drawn"].includes(doc.status)) fail(409, "WRONG_STAGE", "Names can't be drawn after the reveal.");
      const assignments = drawNames(doc);
      if (doc.status === "drawn") doc.previous = doc.assignments;
      Object.assign(doc, { assignments, status: "drawn", revealMode: "" });
      doc.questions = [];
      for (const participant of doc.participants) participant.giftStatus = "not-started";
      break;
    }
    case "startReveal":
      if (doc.status !== "drawn") fail(409, "WRONG_STAGE", "Draw names before the reveal.");
      if (!doc.revealMode) fail(422, "VALIDATION_ERROR", "Choose a reveal mode first.");
      doc.status = "revealed";
      break;
    case "complete":
      if (doc.status !== "revealed") fail(409, "WRONG_STAGE", "Start the reveal before completing the event.");
      doc.status = "completed";
      break;
    case "announce":
      doc.announcements = [{ id: globalThis.crypto.randomUUID(), text: input.text, at: now }, ...doc.announcements].slice(0, MAX_ANNOUNCEMENTS);
      break;
    case "updateMe":
      if (input.wishlist) me.wishlist = input.wishlist;
      if (input.giftStatus) {
        if (!drawn) fail(409, "WRONG_STAGE", "Gift progress starts after the draw.");
        me.giftStatus = input.giftStatus;
      }
      break;
    case "ask": {
      const recipient = drawn ? doc.assignments[me.id] : null;
      if (!recipient) fail(409, "WRONG_STAGE", "You can ask questions after the draw.");
      if (doc.questions.length >= MAX_QUESTIONS) fail(409, "TOO_MANY_QUESTIONS", "This event has reached its question limit.");
      doc.questions.push({ id: globalThis.crypto.randomUUID(), fromId: me.id, toId: recipient, q: input.text, a: "", at: now });
      break;
    }
    case "answer": {
      const question = doc.questions.find((q) => q.id === input.questionId && q.toId === me.id);
      if (!question) fail(404, "QUESTION_NOT_FOUND", "This question was not found.");
      question.a = input.text;
      break;
    }
    case "thank": {
      if (!isRevealed(doc)) fail(409, "WRONG_STAGE", "Thank-you notes open after a digital reveal.");
      const santa = Object.keys(doc.assignments).find((giver) => doc.assignments[giver] === me.id);
      if (doc.thanks.length >= MAX_THANKS) fail(409, "TOO_MANY_THANKS", "This event has reached its message limit.");
      doc.thanks.push({ id: globalThis.crypto.randomUUID(), from: me.id, to: santa, text: input.text, at: now });
      break;
    }
  }
  doc.updatedAt = now;
  return doc;
}
