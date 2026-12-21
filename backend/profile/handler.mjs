import { z } from "zod";
import { nextWeeklyDigest } from "../shared/reminder-rules.mjs";
import { authenticated, bodyOf, HttpError, success, validate } from "../shared/http.mjs";
import { publicRecord, readRecord, saveRecord, table, versionGuard, workspaceKey } from "../shared/workspace.mjs";

export const preferencesKey = "PROFILE#PREFERENCES";
export const digestKey = "DIGEST#WEEKLY";
export const defaultPreferences = {
  displayName: "", city: "", timeZone: "Asia/Kolkata",
  eventReminders: true, dayBefore: false, eventDay: false, giftReminders: true, giftFrequencyDays: 1, departureReminders: true, departureMinutes: 10,
  arrivalNotifications: true, browserAlerts: false, weeklySummary: false,
};

const timeZone = z.string().min(1).max(80).refine((value) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, "Choose a valid IANA time zone.");

export const preferences = z.strictObject({
  displayName: z.string().trim().max(120), city: z.string().trim().max(160), timeZone,
  arrivalNotifications: z.boolean().optional(), eventReminders: z.boolean().optional(), giftFrequencyDays: z.int().min(1).max(7).optional(),
  dayBefore: z.boolean(), eventDay: z.boolean(), giftReminders: z.boolean(), departureReminders: z.boolean(),
  departureMinutes: z.int().min(1).max(180), browserAlerts: z.boolean(), weeklySummary: z.boolean(),
});

export async function readPreferences(subject) {
  const data = publicRecord(await readRecord(subject, preferencesKey));
  return { ...defaultPreferences, version: 0, ...data };
}

export const handler = authenticated(async (request, subject) => {
  if (request.routeKey === "GET /me") return success(await readPreferences(subject));
  if (request.routeKey === "PATCH /me/preferences") {
    const { version, preferences: values } = validate(z.strictObject({ version: z.int().nonnegative(), preferences }), bodyOf(request));
    const current = await readRecord(subject, digestKey);
    const digest = {
      ...workspaceKey(subject, digestKey), version: (current?.version ?? 0) + 1,
      ...(values.weeklySummary && { dueBucket: "DIGEST", dueAt: nextWeeklyDigest(Date.now(), values.timeZone) }),
      timeZone: values.timeZone,
    };
    return success(await saveRecord(subject, preferencesKey, { ...defaultPreferences, ...(await readPreferences(subject)), ...values }, version, undefined,
      [{ Put: { TableName: table, Item: digest, ...versionGuard(current?.version ?? 0) } }]));
  }
  throw new HttpError(404, "ROUTE_NOT_FOUND", "This route was not found.");
});
