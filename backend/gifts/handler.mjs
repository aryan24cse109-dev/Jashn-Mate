import { randomUUID } from "node:crypto";
import { z } from "zod";
import { authenticated, bodyOf, HttpError, success, validate } from "../shared/http.mjs";
import { festivalsForYear } from "../shared/calendar.mjs";
import { idSchema, money, notes, shortText, yearSchema } from "../shared/workspace-schema.mjs";
import { deleteRecord, listRecords, publicRecord, readRecord, saveRecord, table } from "../shared/workspace.mjs";
import { eventVersionCheck, requireEvent } from "../events/store.mjs";

export const gift = z.strictObject({
  name: shortText, recipient: shortText.optional(), category: shortText, plannedBudget: money, actualAmount: money,
  preference: z.enum(["undecided", "online", "in-store"]), store: shortText,
  deadline: z.iso.date().nullable(), status: z.enum(["not-decided", "planned", "purchased", "delivered"]), notes,
  reminderEnabled: z.boolean().optional(),
}).refine((value) => value.status === "not-decided" || value.name, { path: ["name"], message: "Enter a gift name for this status." });
export const giftKey = (id) => "GIFT#" + id;
const festivalId = z.string().regex(/^[a-z0-9-]{1,80}$/);
const startGift = z.union([
  z.strictObject({ eventId: idSchema, requestId: idSchema.optional(), gift }),
  z.strictObject({ festivalId, year: yearSchema, requestId: idSchema.optional(), gift }),
]);

export async function festivalGiftTarget(userId, id, year) {
  const festival = festivalsForYear(year).find((entry) => entry.id === id);
  const key = "FESTIVAL#" + year + "#" + id;
  const plan = await readRecord(userId, key);
  if (!festival || !plan || !plan.giftRequired) {
    throw new HttpError(422, "GIFT_NOT_REQUIRED", "Choose a celebration with a saved gift requirement.");
  }
  return { key, festival, plan };
}

export function festivalGiftCheck(userId, target) {
  return { ConditionCheck: {
    TableName: table, Key: { userId, sk: target.key },
    ConditionExpression: "#v = :v",
    ExpressionAttributeNames: { "#v": "version" }, ExpressionAttributeValues: { ":v": target.plan.version },
  } };
}

export const handler = authenticated(async (request, userId) => {
  if (request.routeKey === "GET /gifts") {
    return success((await listRecords(userId, "GIFT#")).map(publicRecord));
  }
  if (request.routeKey === "GET /gifts/targets") {
    const plans = await listRecords(userId, "FESTIVAL#");
    const records = await listRecords(userId, "GIFT#");
    return success(plans.filter((plan) => plan.giftRequired || records.some(({ festivalKey }) => festivalKey === plan.sk))
      .flatMap((plan) => {
        const festival = festivalsForYear(plan.year).find(({ id }) => id === plan.festivalId);
        return festival ? [{ id: plan.sk, festivalId: festival.id, year: plan.year, name: festival.name,
          date: festival.date, giftRequired: Boolean(plan.giftRequired), status: plan.status === "completed" ? "completed" : "planned" }] : [];
      }));
  }
  if (request.routeKey === "POST /gifts") {
    const { eventId, festivalId: selectedFestival, year, requestId, gift: value } = validate(startGift, bodyOf(request));
    const id = requestId ?? randomUUID();
    const lookup = async () => {
      const previous = requestId && await readRecord(userId, giftKey(id));
      if (!previous) return null;
      if (previous.eventId !== eventId || (previous.festivalKey ?? null) !== (selectedFestival ? "FESTIVAL#" + year + "#" + selectedFestival : null)) {
        throw new HttpError(409, "ID_CONFLICT", "This request ID belongs to another gift target.");
      }
      return success(publicRecord(previous));
    };
    const previous = await lookup();
    if (previous) return previous;
    const target = selectedFestival ? await festivalGiftTarget(userId, selectedFestival, year) : null;
    const event = eventId ? await requireEvent(userId, eventId) : null;
    if (event && (event.giftRequired !== true || event.status === "cancelled")) {
      throw new HttpError(422, "GIFT_NOT_REQUIRED", "Choose an event that requires a gift and has not been cancelled.");
    }
    const association = target ? { festivalKey: target.key, festivalId: selectedFestival, year } : { eventId };
    try {
      return success(await saveRecord(userId, giftKey(id), { ...value, id, ...association, updatedAt: new Date().toISOString() },
        0, undefined, [target ? festivalGiftCheck(userId, target) : eventVersionCheck(userId, event)]), 201);
    } catch (error) {
      if (error.code === "VERSION_CONFLICT") {
        const existing = await lookup();
        if (existing) return existing;
      }
      throw error;
    }
  }
  const id = validate(idSchema, request.pathParameters?.giftId);
  const record = await readRecord(userId, giftKey(id));
  if (!record) throw new HttpError(404, "GIFT_NOT_FOUND", "This gift was not found.");

  if (request.routeKey === "PATCH /gifts/{giftId}") {
    const { version, gift: value } = validate(z.strictObject({ version: z.int().positive(), gift }), bodyOf(request));
    const { eventId, festivalKey, festivalId: selectedFestival, year } = record;
    return success(await saveRecord(userId, giftKey(id), { ...value, id, eventId, festivalKey,
      festivalId: selectedFestival, year, updatedAt: new Date().toISOString() }, version, eventId));
  }
  if (request.routeKey === "DELETE /gifts/{giftId}") {
    await deleteRecord(userId, giftKey(id), validate(z.int().positive(), Number(request.headers?.["if-match"])));
    return success({ id });
  }
  throw new HttpError(404, "ROUTE_NOT_FOUND", "This route was not found.");
});
