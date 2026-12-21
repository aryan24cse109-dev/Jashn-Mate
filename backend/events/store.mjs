import { randomUUID } from "node:crypto";
import { QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { database, getItem } from "../shared/dynamo.mjs";
import { HttpError } from "../shared/http.mjs";
import { eventInstant } from "../shared/event-schema.mjs";

const table = process.env.EVENTS_TABLE;
const eventKey = (userId, id) => ({ userId, sk: "EVENT#" + id });

function present(item) {
  const { userId, sk, ...event } = item;
  return event;
}

async function queryOwner(userId, prefix, { limit, ascending = true } = {}) {
  let cursor;
  const items = [];
  do {
    const result = await database.send(new QueryCommand({
      TableName: table,
      KeyConditionExpression: "userId = :user AND begins_with(sk, :prefix)",
      ExpressionAttributeValues: { ":user": userId, ":prefix": prefix },
      ExclusiveStartKey: cursor,
      ConsistentRead: true,
      ScanIndexForward: ascending,
      Limit: limit ? limit - items.length : undefined,
    }));
    items.push(...(result.Items ?? []));
    cursor = result.LastEvaluatedKey;
  } while (cursor && (!limit || items.length < limit));
  return items;
}

export async function listEvents(userId) {
  const events = await queryOwner(userId, "EVENT#");
  return events.map(present).sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}

export async function recentActivity(userId) {
  return (await queryOwner(userId, "ACT#", { limit: 8, ascending: false }))
    .map(({ id, eventId, title, type, occurredAt }) => ({ id, eventId, title, type, occurredAt }));
}

export async function requireEvent(userId, id) {
  const item = await getItem(table, eventKey(userId, id));
  if (!item) throw new HttpError(404, "EVENT_NOT_FOUND", "This event was not found.");
  return present(item);
}

function schedule(fields) {
  const { date, startTime, endTime, timeZone } = fields;
  const startsAt = eventInstant(date, startTime, timeZone);
  const endsAt = endTime ? eventInstant(date, endTime, timeZone) : null;
  if (!startsAt || (endTime && (!endsAt || endsAt <= startsAt))) {
    throw new HttpError(422, "INVALID_SCHEDULE", "Check that the event time exists in its time zone and ends after it starts.");
  }
  return { startsAt, endsAt };
}

export function eventVersionCheck(userId, event) {
  return { ConditionCheck: {
    TableName: table, Key: eventKey(userId, event.id),
    ConditionExpression: "#version = :version",
    ExpressionAttributeNames: { "#version": "version" },
    ExpressionAttributeValues: { ":version": event.version },
  } };
}

export function enableGiftWrite(userId, event) {
  const check = eventVersionCheck(userId, event).ConditionCheck;
  return { Put: {
    TableName: table, ConditionExpression: check.ConditionExpression,
    ExpressionAttributeNames: check.ExpressionAttributeNames, ExpressionAttributeValues: check.ExpressionAttributeValues,
    Item: { ...event, ...check.Key, giftRequired: true, version: event.version + 1, updatedAt: new Date().toISOString() },
  } };
}

async function change(userId, event, type, previousVersion, confirmation = []) {
  const occurredAt = new Date().toISOString();
  const id = randomUUID();
  const activity = {
    userId, sk: "ACT#" + occurredAt + "#" + id,
    id, eventId: event.id, title: event.name, type, occurredAt,
    expiresAt: Math.floor(Date.now() / 1000) + 90 * 86_400,
  };
  const key = eventKey(userId, event.id);
  const condition = previousVersion === undefined
    ? { ConditionExpression: "attribute_not_exists(sk)" }
    : { ConditionExpression: "#version = :version",
      ExpressionAttributeNames: { "#version": "version" },
      ExpressionAttributeValues: { ":version": previousVersion } };
  const eventWrite = type === "event.deleted"
    ? { Delete: { TableName: table, Key: key, ...condition } }
    : { Put: { TableName: table, Item: { ...event, ...key }, ...condition } };

  try {
    await database.send(new TransactWriteCommand({
      TransactItems: [eventWrite, { Put: { TableName: table, Item: activity } }, ...confirmation],
    }));
  } catch (error) {
    if (error.name === "TransactionCanceledException"
      && error.CancellationReasons?.some(({ Code }) => Code === "ConditionalCheckFailed")) {
      throw new HttpError(409, "EVENT_CONFLICT", "This event changed. Reload it and try again.");
    }
    throw error;
  }
}

export async function insertEvent(userId, { event, requestId, sourceType }) {
  const now = new Date().toISOString();
  const item = {
    ...event, ...schedule(event), id: requestId, sourceType,
    status: "planned", plan: null, version: 1, createdAt: now, updatedAt: now,
  };
  try {
    await change(userId, item, "event.created");
    return { event: item, created: true };
  } catch (error) {
    if (error.code !== "EVENT_CONFLICT") throw error;
    return { event: await requireEvent(userId, requestId), created: false };
  }
}

export async function updateEvent(userId, id, { event, status, plan, giftRequired, version }, confirmation) {
  const current = await requireEvent(userId, id);
  if (current.version !== version) {
    throw new HttpError(409, "EVENT_CONFLICT", "This event changed. Reload it and try again.");
  }
  const updated = {
    ...current, ...(event && { ...event, ...schedule(event) }),
    ...(status && { status }),
    ...(plan && { plan: { ...current.plan, ...plan }, giftRequired }),
    version: version + 1, updatedAt: new Date().toISOString(),
  };
  const addressChanged = event && (event.address !== current.address || event.venue !== current.venue);
  const travelChanged = plan && ["pickup", "destination", "travelMode"].some((key) =>
    plan[key] !== undefined && plan[key] !== (current.plan?.[key] ?? (key === "travelMode" ? "Car" : "")));
  if (updated.plan && (addressChanged || (travelChanged && plan.routeMinutes === undefined))) {
    updated.plan = { ...updated.plan, routeMinutes: null, routeDestination: null, routeFromEventId: null, routeFromDestination: null };
  }
  if (updated.plan?.attendanceTime && !eventInstant(updated.date, updated.plan.attendanceTime, updated.timeZone)) {
    throw new HttpError(422, "INVALID_ATTENDANCE_TIME", "The plan’s attendance time does not exist on this date in the event time zone.");
  }
  if (updated.plan?.departureTime) {
    const departure = eventInstant(updated.date, updated.plan.departureTime, updated.timeZone);
    const attendance = updated.plan.attendanceTime
      ? eventInstant(updated.date, updated.plan.attendanceTime, updated.timeZone) : updated.startsAt;
    if (!departure || departure >= attendance) {
      throw new HttpError(422, "INVALID_DEPARTURE_TIME", "Choose a valid time before attendance in the event time zone.");
    }
  }
  const type = plan ? (current.plan ? "plan.updated" : "plan.created")
    : status === "completed" && current.status !== "completed" ? "event.completed"
    : status === "cancelled" && current.status !== "cancelled" ? "event.cancelled" : "event.updated";
  await change(userId, updated, type, version, confirmation);
  return updated;
}

export async function deleteEvent(userId, id, version) {
  const current = await requireEvent(userId, id);
  await change(userId, current, "event.deleted", version);
  return { id };
}

export { summarizeEvents } from "../shared/dashboard.mjs";
