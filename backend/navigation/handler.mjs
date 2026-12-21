import { geocode, calculate } from "../shared/location.mjs";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { authenticated, bodyOf, HttpError, success, validate } from "../shared/http.mjs";
import { address, coordinates, idSchema, travelMode } from "../shared/workspace-schema.mjs";
import { isArrival, byAttendance, departureInstant, destinationOf } from "../shared/travel.mjs";
import { readPreferences } from "../profile/handler.mjs";
import { database } from "../shared/dynamo.mjs";
import { readRecord, table as workspace, workspaceKey } from "../shared/workspace.mjs";
import { listEvents, requireEvent, updateEvent } from "../events/store.mjs";

async function arrival(userId, input) {
  const event = await requireEvent(userId, input.eventId);
  const target = event.plan?.routeDestination;
  if (event.status !== "planned" || !target || !isArrival(input.position, target, input.accuracy)) {
    throw new HttpError(422, "ARRIVAL_NOT_VERIFIED", "Arrival requires an accurate location near the saved destination.");
  }
  const key = "ARRIVAL#" + event.id;
  const arrivedAt = new Date().toISOString();
  const next = (await listEvents(userId)).filter((item) => item.id !== event.id && item.date === event.date
    && item.status === "planned" && item.plan?.attendanceStatus !== "skipping"
    && byAttendance(item, event) >= 0).sort(byAttendance)[0];
  const notify = (await readPreferences(userId)).arrivalNotifications;
  const message = "Arrived at " + event.name + ".";
  let nextDeparture = next ? departureInstant(next) : null;
  try {
    await database.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: process.env.EVENTS_TABLE, Key: { userId, sk: "EVENT#" + event.id },
        ConditionExpression: "#v = :v", ExpressionAttributeNames: { "#v": "version" }, ExpressionAttributeValues: { ":v": event.version } } },
      { Put: { TableName: workspace, Item: { ...workspaceKey(userId, key), arrivedAt, eventId: event.id },
        ConditionExpression: "attribute_not_exists(sk)" } },
      ...(notify ? [{ Put: { TableName: workspace, Item: {
        ...workspaceKey(userId, "NOTICE#" + arrivedAt + "#arrival-" + event.id), id: "arrival-" + event.id,
        eventId: event.id, createdAt: arrivedAt, read: false, type: "arrival", message, version: 1,
        expiresAt: Math.floor(Date.now() / 1000) + 90 * 86_400,
      } } }] : []),
    ] }));
  } catch (error) {
    if (error.CancellationReasons?.[1]?.Code === "ConditionalCheckFailed") {
      const stored = await readRecord(userId, key);
      return { arrivedAt: stored?.arrivedAt, duplicate: true, nextDeparture, nextNeedsRoute: Boolean(next && !nextDeparture) };
    }
    if (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") {
      throw new HttpError(409, "EVENT_CONFLICT", "Reload the event and start tracking again.");
    }
    throw error;
  }
  if (next && !nextDeparture && destinationOf(next) && !Number.isFinite(next.plan?.routeMinutes)) {
    try {
      const match = (await geocode({ address: destinationOf(next) }))[0];
      if (match) {
        const route = await calculate({ origin: target, destination: match.position, mode: next.plan?.travelMode ?? "Car" });
        const saved = await updateEvent(userId, next.id, {
          version: next.version, giftRequired: next.giftRequired, plan: {
            attendanceTime: null, activities: [], notes: "", checklist: [], ...next.plan,
            routeMinutes: Math.min(1440, Math.ceil(route.seconds / 60)), routeDestination: route.destination,
            routeFromEventId: event.id, routeFromDestination: destinationOf(event).slice(0, 500),
          },
        });
        nextDeparture = departureInstant(saved);
      }
    } catch (error) {
      console.warn("Next departure estimate unavailable", error.name);
    }
  }
  return { arrivedAt, duplicate: false, nextDeparture, nextNeedsRoute: Boolean(next && !nextDeparture) };
}

export const handler = authenticated(async (request, userId) => {
  const body = bodyOf(request);
  switch (request.routeKey) {
    case "POST /navigation/geocode":
      return success((await geocode(validate(z.strictObject({ address: address.min(2) }), body))).map(({ position, label }) => ({ position, label })));
    case "POST /navigation/route":
      return success(await calculate(validate(z.strictObject({ origin: coordinates, destination: coordinates, mode: travelMode }), body)));
    case "POST /navigation/arrival":
      return success(await arrival(userId, validate(z.strictObject({
        eventId: idSchema, position: coordinates, accuracy: z.number().positive().max(50),
      }), body)));
    default:
      throw new HttpError(404, "ROUTE_NOT_FOUND", "This route was not found.");
  }
});
