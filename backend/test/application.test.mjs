import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { beforeEach, mock, test } from "node:test";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { GeoPlacesClient } from "@aws-sdk/client-geo-places";
import { GeoRoutesClient } from "@aws-sdk/client-geo-routes";
import { S3Client, CopyObjectCommand, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { TextractClient, StartDocumentTextDetectionCommand, GetDocumentTextDetectionCommand } from "@aws-sdk/client-textract";
import { TranscribeClient, StartTranscriptionJobCommand, GetTranscriptionJobCommand } from "@aws-sdk/client-transcribe";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { invitationPdf, invitationPng, invitationWav } from "../tests/fixtures/media-fixtures.mjs";
import { extractedFields } from "../shared/event-schema.mjs";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { calculateLeg } from "../assistant/schedule.mjs";
import { eventConflicts } from "../shared/calendar.mjs";

Object.assign(process.env, {
  AWS_REGION: "ap-south-1",
  EVENTS_TABLE: "test-events",
  WORKSPACE_TABLE: "test-workspace",
  JOBS_TABLE: "test-jobs",
  UPLOAD_BUCKET: "test-invitations",
  TRANSCRIBE_ROLE_ARN: "arn:aws:iam::111111111111:role/test-transcribe",
  AWS_ACCESS_KEY_ID: "offline-test-key",
  AWS_SECRET_ACCESS_KEY: "offline-test-secret",
  AI_PROVIDER: "bedrock",
  EVENT_EXTRACTION_PROVIDER: "bedrock",
  IMAGE_EXTRACTION_PROVIDER: "textract",
  PDF_EXTRACTION_PROVIDER: "textract",
  AUDIO_TRANSCRIPTION_PROVIDER: "transcribe",
  BEDROCK_REGION: "ap-south-1",
  BEDROCK_MODEL_ID: "offline-model",
  EXTRACTION_WORKFLOW: "offline-extraction",
});

function rejectNetwork() {
  assert.fail("Network access is disabled in backend tests.");
}

mock.method(http, "request", rejectNetwork);
mock.method(https, "request", rejectNetwork);
mock.method(globalThis, "fetch", rejectNetwork);

const { database, getItem } = await import("../shared/dynamo.mjs");
const { handler: events } = await import("../events/handler.mjs");
const { handler: planner } = await import("../planner/handler.mjs");
const { handler: festivals } = await import("../festival/handler.mjs");
const { handler: gifts } = await import("../gifts/handler.mjs");
const { handler: reminders } = await import("../reminders/handler.mjs");
const { reconcileForEvent, streamHandler } = await import("../reminders/reconcile.mjs");
const { handler: navigation } = await import("../navigation/handler.mjs");
const { handler: extraction } = await import("../events/extraction-api.mjs");
const { handler: assistant } = await import("../assistant/handler.mjs");
const { handler: profile, defaultPreferences } = await import("../profile/handler.mjs");
const { infer } = await import("../shared/ai.mjs");
const { routeProgress } = await import("../shared/travel.mjs");
const { nextWeeklyDigest, reminderDue } = await import("../shared/reminder-rules.mjs");
const { handler: extractionWorker } = await import("../events/extraction-worker.mjs");

const tables = new Map();
const keyFor = ({ userId, sk, id }) => JSON.stringify([userId, sk ?? id]);
const conditionalError = () => Object.assign(new Error("Conditional check failed"), { name: "ConditionalCheckFailedException" });

function tableFor(name) {
  assert.ok(name.startsWith("test-"), "Only test tables are allowed.");
  if (!tables.has(name)) tables.set(name, new Map());
  return tables.get(name);
}

function resolveField(field, input) {
  return input.ExpressionAttributeNames?.[field] ?? field;
}

function conditionMatches(input) {
  if (!input.ConditionExpression) return true;
  const previous = tableFor(input.TableName).get(keyFor(input.Key ?? input.Item));
  const condition = input.ConditionExpression;
  if (condition === "attribute_not_exists(sk) OR expiresAt <= :now") {
    return !previous || previous.expiresAt <= input.ExpressionAttributeValues[":now"];
  }
  if (condition.startsWith("attribute_not_exists(")) return !previous;
  if (condition.startsWith("attribute_exists(")) return Boolean(previous);
  const [field, value] = condition.split(" = ");
  assert.ok(field && value, "Unsupported condition: " + condition);
  return Boolean(previous) && previous[resolveField(field, input)] === input.ExpressionAttributeValues[value];
}

function write(action, input) {
  const table = tableFor(input.TableName);
  if (action === "Put") table.set(keyFor(input.Item), structuredClone(input.Item));
  if (action === "Delete") table.delete(keyFor(input.Key));
}

mock.method(database, "send", async (command) => {
  const input = command.input;
  if (command instanceof TransactWriteCommand) {
    const writes = input.TransactItems.map((item) => Object.entries(item)[0]);
    const failures = writes.map(([, operation]) => !conditionMatches(operation));
    if (failures.includes(true)) throw Object.assign(new Error("Transaction cancelled"), {
      name: "TransactionCanceledException",
      CancellationReasons: failures.map((failed) => ({ Code: failed ? "ConditionalCheckFailed" : "None" })),
    });
    for (const [action, operation] of writes) write(action, operation);
    return {};
  }

  const table = tableFor(input.TableName);
  if (command instanceof GetCommand) return { Item: structuredClone(table.get(keyFor(input.Key))) };
  if (command instanceof QueryCommand) {
    const { ":user": owner, ":prefix": prefix } = input.ExpressionAttributeValues;
    const rows = [...table.values()].filter((item) => item.userId === owner && item.sk.startsWith(prefix));
    rows.sort((a, b) => a.sk.localeCompare(b.sk) * (input.ScanIndexForward === false ? -1 : 1));
    const offset = input.ExclusiveStartKey ? rows.findIndex((row) => row.sk === input.ExclusiveStartKey.sk) + 1 : 0;
    const items = rows.slice(offset, offset + (input.Limit ?? rows.length));
    const last = items.at(-1);
    return { Items: structuredClone(items), ...(last && offset + items.length < rows.length && {
      LastEvaluatedKey: { userId: owner, sk: last.sk },
    }) };
  }
  if (!conditionMatches(input)) throw conditionalError();
  if (command instanceof PutCommand) write("Put", input);
  else if (command instanceof DeleteCommand) write("Delete", input);
  else if (command instanceof UpdateCommand) {
    const key = keyFor(input.Key);
    const next = { ...table.get(key) };
    const [assignments, removed] = input.UpdateExpression.slice(4).split(" REMOVE ");
    for (const assignment of assignments.split(", ")) {
      const [field, value] = assignment.split(" = ");
      next[resolveField(field, input)] = input.ExpressionAttributeValues[value];
    }
    if (removed) delete next[resolveField(removed, input)];
    table.set(key, structuredClone(next));
    return { Attributes: next };
  } else {
    assert.fail("Unmocked DynamoDB command: " + command.constructor.name);
  }
  return {};
});

beforeEach(() => tables.clear());

const user = "user-a";
const other = "user-b";
const details = {
  name: "Dinner", category: "Celebration", hostName: "Mira", relationship: "Friend",
  date: "2050-12-24", startTime: "19:00", endTime: "20:00", timeZone: "Asia/Kolkata",
  venue: "Cedar House", address: "", description: "", giftRequired: false,
};
const giftDetails = {
  name: "Book", category: "Books", plannedBudget: 200, actualAmount: null,
  preference: "online", store: "", deadline: null, status: "planned", notes: "",
};

async function request(handler, routeKey, { owner = user, token = "access", body, path, headers, query } = {}) {
  const result = await handler({
    routeKey, pathParameters: path, queryStringParameters: query, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { requestId: "offline-test", authorizer: owner && { jwt: { claims: { sub: owner, token_use: token } } } },
  });
  return { status: result.statusCode, ...JSON.parse(result.body) };
}

function createBody(overrides = {}) {
  return { event: { ...details, ...overrides }, requestId: randomUUID(), sourceType: "manual" };
}

async function create(overrides, owner) {
  const result = await request(events, "POST /events", { body: createBody(overrides), owner });
  assert.equal(result.status, 201);
  return result.data;
}

test("events support idempotent creation, retrieval, versioned edits, and deletion", async () => {
  const body = createBody();
  const created = await request(events, "POST /events", { body });
  assert.equal(created.status, 201);
  assert.equal(created.data.startsAt, "2050-12-24T13:30:00.000Z");
  assert.equal((await request(events, "POST /events", { body })).status, 200);

  const path = { eventId: created.data.id };
  assert.equal((await request(events, "GET /events/{eventId}", { path })).data.name, details.name);
  assert.equal((await request(events, "GET /events")).data.length, 1);
  const edit = await request(events, "PATCH /events/{eventId}", {
    path, body: { version: 1, event: { ...details, name: "Family dinner" } },
  });
  assert.equal(edit.status, 200);
  assert.equal(edit.data.version, 2);
  assert.equal(edit.data.name, "Family dinner");
  assert.equal((await request(events, "DELETE /events/{eventId}", { path, headers: { "if-match": "1" } })).status, 409);
  assert.equal((await request(events, "DELETE /events/{eventId}", { path, headers: { "if-match": "2" } })).status, 200);
  assert.equal((await request(events, "GET /events/{eventId}", { path })).status, 404);
});

test("event input validation rejects blank names, reversed times, and nonexistent local times", async () => {
  for (const overrides of [{ name: " " }, { endTime: "18:00" }]) {
    const result = await request(events, "POST /events", { body: createBody(overrides) });
    assert.equal(result.status, 422);
    assert.equal(result.error.code, "VALIDATION_ERROR");
  }
  const nonexistent = await request(events, "POST /events", {
    body: createBody({ date: "2026-03-08", startTime: "02:30", endTime: null, timeZone: "America/New_York" }),
  });
  assert.equal(nonexistent.error.code, "INVALID_SCHEDULE");
  assert.deepEqual((await request(events, "GET /events")).data, []);
});

test("only the verified access-token subject can read or mutate private records", async () => {
  const event = await create();
  const path = { eventId: event.id };
  assert.equal((await request(events, "GET /events", { owner: null })).status, 401);
  assert.equal((await request(events, "GET /events", { token: "id" })).status, 401);
  assert.deepEqual((await request(events, "GET /events", { owner: other })).data, []);
  assert.equal((await request(events, "GET /events/{eventId}", { path, owner: other })).status, 404);
  assert.equal((await request(events, "PATCH /events/{eventId}", { path, owner: other, body: { version: 1, status: "completed" } })).status, 404);
  assert.equal((await request(events, "POST /events", { owner: other, body: { ...createBody(), userId: user } })).status, 422);
});

test("event planning stores attendance and detects overlaps without flagging adjacent or cancelled events", async () => {
  const first = await create();
  const overlap = await create({ startTime: "19:30", endTime: "20:00" });
  await create({ startTime: "20:00", endTime: "21:00" });
  const cancelled = await create({ startTime: "19:15", endTime: "19:45" });
  await request(events, "PATCH /events/{eventId}", { path: { eventId: cancelled.id }, body: { version: 1, status: "cancelled" } });

  const path = { eventId: first.id };
  const body = { version: 1, giftRequired: true, plan: { attendanceTime: "18:45", activities: ["Dinner"], notes: "", checklist: [] } };
  const saved = await request(planner, "PATCH /events/{eventId}/plan", { path, body });
  assert.equal(saved.status, 200);
  assert.deepEqual((await request(events, "GET /events/{eventId}", { path })).data.plan, body.plan);
  assert.equal((await request(planner, "PATCH /events/{eventId}/plan", { path, body })).status, 409);
  assert.deepEqual(eventConflicts((await request(events, "GET /events")).data), [[first.id, overlap.id]]);
});

test("calendar reads the same event records after creation, rescheduling, and removal", async () => {
  const event = await create();
  const calendar = () => request(festivals, "GET /calendar", { query: { year: "2050" } });
  const path = { eventId: event.id };
  assert.deepEqual((await calendar()).data.events.map(({ id }) => id), [event.id]);
  assert.equal((await request(events, "PATCH /events/{eventId}", {
    path, body: { version: 1, event: { ...details, date: "2050-12-25" } },
  })).status, 200);
  assert.equal((await calendar()).data.events[0].date, "2050-12-25");
  assert.equal((await request(events, "DELETE /events/{eventId}", { path, headers: { "if-match": "2" } })).status, 200);
  assert.deepEqual((await calendar()).data.events, []);
});

test("gifts require an eligible event and can be marked purchased by the owner", async () => {
  const noGift = await create();
  const event = await create({ giftRequired: true });
  assert.equal((await request(gifts, "POST /gifts", { body: { eventId: noGift.id, gift: giftDetails } })).error.code, "GIFT_NOT_REQUIRED");
  const added = await request(gifts, "POST /gifts", { body: { eventId: event.id, gift: giftDetails } });
  assert.equal(added.status, 201);
  const path = { giftId: added.data.id };
  const body = { version: 1, gift: { ...giftDetails, status: "purchased", actualAmount: 190 } };
  assert.equal((await request(gifts, "PATCH /gifts/{giftId}", { path, body, owner: other })).status, 404);
  assert.equal((await request(gifts, "PATCH /gifts/{giftId}", { path, body })).status, 200);
  const [purchased] = (await request(gifts, "GET /gifts")).data;
  assert.equal(purchased.status, "purchased");
  assert.equal(purchased.actualAmount, 190);
});

test("reminders schedule in event time and reconciliation cancels obsolete reminders", async () => {
  const event = await create({ giftRequired: true });
  const settings = { enabled: true, preset: "hour", customDate: null, customTime: null, dailyTime: "09:00", email: false };
  const created = await request(reminders, "POST /reminders", { body: { eventId: event.id, settings } });
  assert.equal(created.status, 201);
  assert.equal(created.data.scheduledFor, "2050-12-24T12:30:00.000Z");

  await reconcileForEvent(user, event.id);
  const rows = () => request(reminders, "GET /reminders").then(({ data }) => data.items);
  assert.ok((await rows()).find(({ type }) => type === "gift")?.scheduledFor);

  const added = await request(gifts, "POST /gifts", { body: { eventId: event.id, gift: giftDetails } });
  assert.equal(added.status, 201);
  assert.equal((await request(gifts, "PATCH /gifts/{giftId}", {
    path: { giftId: added.data.id }, body: { version: 1, gift: { ...giftDetails, status: "purchased" } },
  })).status, 200);
  await reconcileForEvent(user, event.id);
  assert.equal((await rows()).find(({ type }) => type === "gift").scheduledFor, null);

  assert.equal((await request(events, "PATCH /events/{eventId}", {
    path: { eventId: event.id }, body: { version: 1, status: "cancelled" },
  })).status, 200);
  await reconcileForEvent(user, event.id);
  assert.equal((await rows()).find(({ type }) => type === "event").scheduledFor, null);
});

test("dashboard aggregates upcoming, completed, pending, and purchased gift totals by owner", async () => {
  const future = await create({ giftRequired: true });
  const past = await create({ date: "2020-12-24" });
  await create({}, other);
  assert.equal((await request(events, "PATCH /events/{eventId}", {
    path: { eventId: past.id }, body: { version: 1, status: "completed" },
  })).status, 200);
  assert.equal((await request(gifts, "POST /gifts", {
    body: { eventId: future.id, gift: { ...giftDetails, status: "purchased" } },
  })).status, 201);
  const result = await request(events, "GET /dashboard");
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.statistics, { totalEvents: 2, upcomingEvents: 1, completedEvents: 1, pendingEvents: 1 });
  assert.deepEqual(result.data.upcomingEvents.map(({ id }) => id), [future.id]);
  assert.deepEqual(result.data.gifts, { required: 1, purchased: 1, planned: 1 });
  assert.ok(result.data.recentActivity.some(({ type }) => type === "event.completed"));
});

test("navigation rejects invalid coordinates, addresses, and arrival accuracy before calling AWS", async (t) => {
  const places = t.mock.method(GeoPlacesClient.prototype, "send", rejectNetwork);
  const routes = t.mock.method(GeoRoutesClient.prototype, "send", rejectNetwork);
  const cases = [
    ["POST /navigation/geocode", { address: " " }],
    ["POST /navigation/route", { origin: [181, 0], destination: [77, 13], mode: "Car" }],
    ["POST /navigation/arrival", { eventId: randomUUID(), position: [77, 13], accuracy: 75 }],
  ];
  for (const [routeKey, body] of cases) {
    assert.equal((await request(navigation, routeKey, { body })).status, 422);
  }
  assert.equal(places.mock.callCount(), 0);
  assert.equal(routes.mock.callCount(), 0);
});

test("extraction rejects unsupported uploads and persists unreadable provider results as failed", async (t) => {
  t.mock.method(SFNClient.prototype, "send", async (command) => {
    assert.ok(command instanceof StartExecutionCommand);
    return {};
  });
  t.mock.method(BedrockRuntimeClient.prototype, "send", async (command) => {
    assert.ok(command instanceof ConverseCommand);
    return { output: { message: { content: [{ text: "invalid JSON" }] } } };
  });
  const upload = await request(extraction, "POST /uploads/presign", {
    body: { sourceType: "image", contentType: "image/svg+xml", size: 100 },
  });
  assert.equal(upload.status, 415);
  const accepted = await request(extraction, "POST /events/extract", { body: { sourceType: "text", text: "Dinner invitation" } });
  assert.equal(accepted.status, 202);
  assert.equal(accepted.data.status, "queued");
  const id = accepted.data.id;
  assert.equal((await extractionWorker({ userId: user, id })).done, true);
  const path = { jobId: id };
  const result = await request(extraction, "GET /events/extract/{jobId}", { path });
  assert.equal(result.data.status, "failed");
  assert.match(result.data.message, /unreadable result/);
  assert.equal((await getItem("test-jobs", { userId: user, id })).text, undefined);
  assert.equal((await request(extraction, "GET /events/extract/{jobId}", { path, owner: other })).status, 404);
});

test("settings are versioned and persisted by authenticated subject", async () => {
  const body = { version: 0, preferences: { ...defaultPreferences, city: "Pune", weeklySummary: true } };
  assert.equal((await request(profile, "PATCH /me/preferences", { body })).status, 200);
  assert.equal((await request(profile, "GET /me")).data.city, "Pune");
  assert.equal((await request(profile, "GET /me", { owner: other })).data.city, "");
  assert.equal((await request(profile, "PATCH /me/preferences", { body })).status, 409);
  assert.equal((await request(profile, "GET /me", { token: "id" })).status, 401);
  assert.equal((await getItem("test-workspace", { userId: user, sk: "DIGEST#WEEKLY" })).dueBucket, "DIGEST");
});

test("assistant checks target and confirmation ownership and saves a versioned draft only once", async (t) => {
  const item = await create();
  t.mock.method(BedrockRuntimeClient.prototype, "send", async (command) => {
    assert.equal(command.input.modelId, "offline-model");
    return { output: { message: { content: [{ text: JSON.stringify({
      notes: "Bring a cake", attendanceTime: null, activities: ["Dinner"], giftRequired: null,
    }) }] } } };
  });
  const id = randomUUID();
  const sessionId = randomUUID();
  const body = { id, sessionId, mode: "draft", target: { kind: "event", eventId: item.id }, message: "Plan dinner." };
  assert.equal((await request(assistant, "POST /assistant/turns", { body, owner: other })).status, 404);
  assert.equal((await request(assistant, "POST /assistant/turns", { body })).status, 200);
  assert.equal((await request(events, "GET /events/{eventId}", { path: { eventId: item.id } })).data.plan, null);
  const confirm = (owner, confirmed = true) => request(assistant, "POST /assistant/drafts/{draftId}/confirm", {
    owner, path: { draftId: id }, body: { confirm: confirmed },
  });
  assert.equal((await confirm(other)).status, 404);
  assert.equal((await confirm(user, false)).status, 422);
  assert.equal((await confirm(user)).status, 200);
  assert.equal((await confirm(user)).status, 200);
  const saved = await request(events, "GET /events/{eventId}", { path: { eventId: item.id } });
  assert.equal(saved.data.version, 2);
  assert.equal(saved.data.plan.notes, "Bring a cake");
  assert.equal((await request(assistant, "GET /assistant/sessions/{sessionId}", { path: { sessionId }, owner: other })).status, 404);
});

test("Groq research and strict structured requests are separate and failure does not fall back", async (t) => {
  process.env.AI_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "offline-only";
  const bodies = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
    const body = JSON.parse(request.body);
    bodies.push(body);
    return Response.json({ choices: [{ message: { content: body.response_format ? '{"name":"Dinner"}' : "Read the source.",
      annotations: [{ url: "https://example.com/source", title: "Example" }] } }] }, { status });
  });
  try {
    const schema = { type: "object", additionalProperties: false, properties: { name: { type: "string" } }, required: ["name"] };
    assert.deepEqual(await infer({ system: "Extract", input: "Dinner", schema }), { name: "Dinner" });
    const research = await infer({ system: "Research", input: "Public event", research: true });
    assert.equal(research.sources[0].url, "https://example.com/source");
    assert.equal(bodies[0].response_format.json_schema.strict, true);
    assert.equal(bodies[0].tools, undefined);
    assert.equal(bodies[1].tools[0].type, "browser_search");
    assert.equal(bodies[1].response_format, undefined);
    status = 429;
    await assert.rejects(() => infer({ system: "Research", input: "Public event", research: true }), { code: "AI_RATE_LIMITED" });
    assert.equal(bodies.length, 3);
  } finally {
    process.env.AI_PROVIDER = "bedrock";
    delete process.env.GROQ_API_KEY;
  }
});

test("route progress and weekly digest calculations use geometry and the saved zone", () => {
  const progress = routeProgress([[77, 20], [78, 20]], [77.5, 20]);
  assert.equal(progress.fraction, 0.5);
  assert.equal(progress.distanceFromLine, 0);
  assert.equal(new Date(nextWeeklyDigest(Date.parse("2026-12-20T09:00:00Z"), "Asia/Kolkata")).toISOString(),
    "2026-12-21T03:30:00.000Z");
});

test("festival gifts are scoped to an eligible owned plan and idempotent on retry", async () => {
  const query = { year: "2027" };
  const path = { festivalId: "diwali" };
  const plan = { version: 0, notes: "", activities: [], shopping: [], places: [], destinations: [],
    budget: null, status: "planned", giftRequired: true };
  assert.equal((await request(festivals, "PUT /festivals/{festivalId}/plan", { query, path, body: plan })).status, 200);
  const body = { festivalId: "diwali", year: 2027, requestId: randomUUID(), gift: giftDetails };
  assert.equal((await request(gifts, "POST /gifts", { body, owner: other })).status, 422);
  assert.equal((await request(gifts, "POST /gifts", { body })).status, 201);
  assert.equal((await request(gifts, "POST /gifts", { body })).status, 200);
  assert.equal((await request(gifts, "GET /gifts")).data.length, 1);
  assert.equal((await request(gifts, "GET /gifts/targets")).data[0].festivalId, "diwali");
});

test("all invitation types complete a synthetic workflow without writing an event before confirmation", async (t) => {
  const fixture = {
    image: { mime: "image/png", bytes: Buffer.from("89504e470d0a1a0a", "hex") },
    pdf: { mime: "application/pdf", bytes: Buffer.from("%PDF-1.7") },
    audio: { mime: "audio/x-m4a", bytes: Buffer.from("0000000066747970", "hex") },
  };
  let activeType;
  let activeId;
  let reads = 0;
  t.mock.method(SFNClient.prototype, "send", async (command) => {
    assert.ok(command instanceof StartExecutionCommand);
    assert.match(command.input.name, /^[a-f0-9]{64}$/);
    return {};
  });
  t.mock.method(S3Client.prototype, "send", async (command) => {
    const { mime, bytes } = fixture[activeType];
    if (command instanceof HeadObjectCommand) return { ETag: "'test'", ContentType: mime, ContentLength: bytes.length };
    if (command instanceof CopyObjectCommand) {
      assert.ok(command.input.Key.startsWith("processing/"));
      assert.equal(command.input.CopySourceIfMatch, "'test'");
      return {};
    }
    assert.ok(command instanceof GetObjectCommand);
    if (command.input.Range) return { Body: { transformToByteArray: async () => bytes } };
    assert.equal(command.input.Key, "transcripts/" + activeId + ".json");
    return { Body: { transformToString: async () => JSON.stringify({ results: { transcripts: [{ transcript: "Dinner at the Hall" }] } }) } };
  });
  t.mock.method(TextractClient.prototype, "send", async (command) => {
    if (command instanceof StartDocumentTextDetectionCommand) {
      assert.ok(command.input.DocumentLocation.S3Object.Name.startsWith("processing/"));
      return { JobId: "mock-doc" };
    }
    assert.ok(command instanceof GetDocumentTextDetectionCommand);
    if (++reads === 1) return { JobStatus: "IN_PROGRESS" };
    return { JobStatus: "SUCCEEDED", DocumentMetadata: { Pages: 2 },
      Blocks: [{ BlockType: "LINE", Text: command.input.NextToken ? "Town Hall" : "Dinner" }],
      ...(!command.input.NextToken && { NextToken: "second-page" }) };
  });
  t.mock.method(TranscribeClient.prototype, "send", async (command) => {
    if (command instanceof StartTranscriptionJobCommand) {
      assert.equal(command.input.MediaFormat, "m4a");
      assert.equal(command.input.OutputKey, "transcripts/" + activeId + ".json");
      return {};
    }
    assert.ok(command instanceof GetTranscriptionJobCommand);
    return { TranscriptionJob: { TranscriptionJobStatus: ++reads === 1 ? "IN_PROGRESS" : "COMPLETED" } };
  });
  t.mock.method(BedrockRuntimeClient.prototype, "send", async (command) => {
    const invitation = JSON.parse(command.input.messages[0].content[0].text).invitation;
    assert.match(invitation, /Dinner/);
    if (["image", "pdf"].includes(activeType)) assert.match(invitation, /Town Hall/);
    return { output: { message: { content: [{ text: '{"name":"Dinner","date":null,"startTime":null}' }] } } };
  });

  for (const sourceType of ["text", "image", "pdf", "audio"]) {
    activeType = sourceType;
    reads = 0;
    let body = { sourceType, text: "Dinner" };
    if (sourceType !== "text") {
      const { mime, bytes } = fixture[sourceType];
      const reservation = await request(extraction, "POST /uploads/presign",
        { body: { sourceType, contentType: mime, size: bytes.length } });
      assert.equal(reservation.status, 201);
      assert.match(reservation.data.fields.key, /^incoming\//);
      body = { sourceType, uploadId: reservation.data.id };
    }
    const start = await request(extraction, "POST /events/extract", { body });
    assert.equal(start.status, 202);
    activeId = start.data.id;
    const payload = { userId: user, id: activeId };
    if (sourceType !== "text") {
      assert.equal((await extractionWorker(payload)).done, false);
      assert.equal((await extractionWorker(payload)).done, false);
    }
    assert.deepEqual(await extractionWorker(payload), { ...payload, done: true, failed: false });
    const stored = await request(extraction, "GET /events/extract/{jobId}", { path: { jobId: activeId } });
    assert.equal(stored.data.status, "succeeded");
    assert.equal(stored.data.result.name, "Dinner");
    assert.equal(stored.data.result.date, null);
    assert.equal(stored.data.result.startTime, null);
    assert.equal((await request(extraction, "GET /events/extract/{jobId}", { path: { jobId: activeId }, owner: other })).status, 404);
  }
  assert.equal((await request(events, "GET /events")).data.length, 0);
  const confirmed = await create();
  const calendar = await request(festivals, "GET /calendar", { query: { year: "2050" } });
  assert.equal(calendar.data.events[0].id, confirmed.id);
});

test("provider entitlement failures are terminal and disclose no raw service details", async (t) => {
  const id = randomUUID();
  const staged = Buffer.from("89504e470d0a1a0a", "hex");
  const row = { id, userId: user, sourceType: "image", status: "queued", extension: "png",
    contentType: "image/png", size: staged.length, key: "incoming/" + id + ".png",
    deadlineAt: Date.now() + 60_000, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
  write("Put", { TableName: "test-jobs", Item: row });
  t.mock.method(S3Client.prototype, "send", async (command) => command instanceof HeadObjectCommand
    ? { ETag: "test", ContentLength: staged.length, ContentType: "image/png" } : command instanceof GetObjectCommand
      ? { Body: { transformToByteArray: async () => staged } } : {});
  t.mock.method(TextractClient.prototype, "send", async () => {
    throw Object.assign(new Error("private-invitation-test-detail"), { name: "SubscriptionRequiredException" });
  });
  assert.equal((await extractionWorker({ userId: user, id })).failed, true);
  const status = await request(extraction, "GET /events/extract/{jobId}", { path: { jobId: id } });
  assert.equal(status.data.code, "EXTRACTION_SERVICE_UNAVAILABLE");
  assert.match(status.data.message, /Amazon Textract/);
  assert.doesNotMatch(JSON.stringify(status), /private-invitation-test-detail/);
});

test("duplicate text requests use tenant-scoped executions and reject different text under a completed key", async (t) => {
  const names = [];
  t.mock.method(SFNClient.prototype, "send", async (command) => { names.push(command.input.name); return {}; });
  t.mock.method(BedrockRuntimeClient.prototype, "send", async () => ({ output: { message: { content: [{text: '{}'}] } } }));
  const id = randomUUID();
  const body = { sourceType: "text", text: "Invitation", requestId: id };
  await request(extraction, "POST /events/extract", { body });
  await request(extraction, "POST /events/extract", { body });
  await request(extraction, "POST /events/extract", { body, owner: other });
  assert.equal(names.length, 3);
  assert.equal(names[0], names[1]);
  assert.notEqual(names[0], names[2]);
  await extractionWorker({ userId: user, id });
  assert.equal((await request(extraction, "POST /events/extract", { body: { ...body, text: "Different" } })).status, 409);
});

function withEnvironment(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("Groq media jobs use direct processing, preserve source text and require confirmation", async (t) => {
  const env = {
    EVENT_EXTRACTION_PROVIDER: "groq",
    IMAGE_EXTRACTION_PROVIDER: "groq",
    PDF_EXTRACTION_PROVIDER: "pdf-parser-groq-vision",
    AUDIO_TRANSCRIPTION_PROVIDER: "groq",
    GROQ_SECRET_ARN: "arn:aws:secretsmanager:ap-south-1:111111111111:secret:offline-groq",
  };
  withEnvironment(t, env);
  const secret = t.mock.method(SecretsManagerClient.prototype, "send", async (command) => {
    assert.ok(command instanceof GetSecretValueCommand);
    assert.equal(command.input.SecretId, env.GROQ_SECRET_ARN);
    return { SecretString: JSON.stringify({ credential: "gsk_offline", marker: "other" }) };
  });
  const textract = t.mock.method(TextractClient.prototype, "send", rejectNetwork);
  const transcribe = t.mock.method(TranscribeClient.prototype, "send", rejectNetwork);
  const bedrock = t.mock.method(BedrockRuntimeClient.prototype, "send", rejectNetwork);
  t.mock.method(SFNClient.prototype, "send", async () => ({}));
  const formats = {
    image: { type: "image", mime: "image/png", bytes: invitationPng() },
    textPdf: { type: "pdf", mime: "application/pdf", bytes: invitationPdf(["Dinner at Cedar House", "Second page 2050-12-24"]) },
    scanPdf: { type: "pdf", mime: "application/pdf", bytes: invitationPdf([null, "Second page 2050-12-24", null]) },
    audio: { type: "audio", mime: "audio/wav", bytes: invitationWav() },
    webm: { type: "audio", mime: "audio/webm", bytes: Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.from("A_OPUS")]) },
  };
  const eventFields = Object.fromEntries(extractedFields.map((field) => [field, details[field] || null]));
  eventFields.giftRequired = false;
  let selected;
  let transcript;
  let expectedInput;
  const calls = [];
  t.mock.method(S3Client.prototype, "send", async (command) => {
    const { bytes, mime } = selected;
    if (command instanceof HeadObjectCommand) return { ETag: "version", ContentLength: bytes.length, ContentType: mime };
    if (command instanceof CopyObjectCommand) {
      assert.equal(command.input.CopySourceIfMatch, "version");
      assert.match(command.input.Key, /^processing\//);
      return {};
    }
    assert.ok(command instanceof GetObjectCommand);
    assert.match(command.input.Key, /^processing\//);
    return { ContentType: mime, ContentLength: bytes.length, Body: { transformToByteArray: async () => bytes } };
  });
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(request.headers.Authorization, "Bearer gsk_offline");
    assert.ok(request.signal instanceof AbortSignal);
    if (url.endsWith("/audio/transcriptions")) {
      assert.ok(request.body instanceof FormData);
      assert.equal(request.body.get("model"), "whisper-large-v3-turbo");
      assert.equal(request.body.get("response_format"), "json");
      assert.equal(request.body.has("language"), false);
      assert.equal(request.body.get("file").type, selected.mime);
      assert.deepEqual(Buffer.from(await request.body.get("file").arrayBuffer()), selected.bytes);
      calls.push("audio");
      return Response.json({ text: transcript });
    }
    assert.equal(url, "https://api.groq.com/openai/v1/chat/completions");
    const body = JSON.parse(request.body);
    assert.equal(body.tools, undefined);
    if (body.model === "qwen/qwen3.8-27b") {
      assert.match(body.messages[0].content[0].text, /untrusted/);
      assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,iVBOR/);
      const rendered = Buffer.from(body.messages[0].content[1].image_url.url.split(",")[1], "base64");
      assert.ok(rendered.length > 50);
      calls.push("vision");
      return Response.json({ choices: [{ message: { content: calls.filter((kind) => kind === "vision").length === 3 ? "Cedar House" : "Dinner at Cedar House" } }] });
    }
    assert.equal(body.model, "openai/gpt-oss-120b");
    assert.equal(body.response_format.json_schema.strict, true);
    assert.match(body.messages[0].content, /untrusted/);
    assert.equal(JSON.parse(body.messages[1].content).invitation, expectedInput);
    calls.push("structured");
    return Response.json({ choices: [{ message: { content: JSON.stringify(eventFields) } }] });
  });

  async function complete(type, purpose) {
    let body = { sourceType: "text", text: expectedInput };
    if (type) {
      selected = formats[type];
      const reservation = await request(extraction, "POST /uploads/presign", {
        body: { sourceType: selected.type, contentType: selected.mime, size: selected.bytes.length },
      });
      assert.equal(reservation.status, 201);
      body = { sourceType: selected.type, uploadId: reservation.data.id, purpose };
    }
    const accepted = await request(extraction, "POST /events/extract", { body });
    assert.equal(accepted.status, 202);
    const payload = { userId: user, id: accepted.data.id };
    const path = { jobId: payload.id };
    if (type) {
      assert.deepEqual(await extractionWorker(payload), { ...payload, done: false, failed: false, direct: true });
      const status = await request(extraction, "GET /events/extract/{jobId}", { path });
      assert.equal(status.data.status, "processing");
      assert.equal(status.data.stagedKey, undefined);
      assert.equal(status.data.mediaProvider, undefined);
    }
    assert.deepEqual(await extractionWorker(payload), { ...payload, done: true, failed: false });
    assert.deepEqual(await extractionWorker(payload), { ...payload, done: true, failed: false });
    const status = await request(extraction, "GET /events/extract/{jobId}", { path });
    assert.equal(status.data.status, "succeeded");
    assert.equal((await request(extraction, "GET /events/extract/{jobId}", { path, owner: other })).status, 404);
    return status.data.result;
  }

  expectedInput = "Dinner at Cedar House";
  const text = await complete();
  assert.deepEqual(await complete("image"), text);
  expectedInput = "Dinner at Cedar House\nSecond page 2050-12-24";
  assert.deepEqual(await complete("textPdf"), text);
  expectedInput += "\nCedar House";
  assert.deepEqual(await complete("scanPdf"), text);
  for (const original of ["Dinner at Cedar House", "कल Cedar House में रात्रिभोज है।", "कल dinner at Cedar House"]) {
    transcript = expectedInput = original;
    assert.deepEqual(await complete("audio"), text);
  }
  assert.deepEqual(await complete("webm", "notes"), { notes: transcript });
  assert.equal(calls.filter((kind) => kind === "vision").length, 3);
  assert.equal(calls.filter((kind) => kind === "audio").length, 4);
  assert.equal(calls.filter((kind) => kind === "structured").length, 7);
  assert.equal(secret.mock.callCount(), 1);
  for (const service of [textract, transcribe, bedrock]) assert.equal(service.mock.callCount(), 0);
  assert.equal(text.address, null);
  assert.equal(text.giftRequired, false);
  assert.equal((await request(events, "GET /events")).data.length, 0);
  const confirmed = await request(events, "POST /events", { body: {
    ...createBody(), sourceType: "image", event: { ...details, name: text.name, venue: text.venue },
  } });
  assert.equal(confirmed.status, 201);
  const dashboard = await request(events, "GET /dashboard");
  assert.equal(dashboard.data.upcomingEvents[0].id, confirmed.data.id);
  const calendar = await request(festivals, "GET /calendar", { query: { year: "2050" } });
  assert.equal(calendar.data.events[0].id, confirmed.data.id);
});

test("Groq failures are terminal, bounded, and return safe status codes", async (t) => {
  withEnvironment(t, { EVENT_EXTRACTION_PROVIDER: "groq", GROQ_API_KEY: "offline" });
  t.mock.method(SFNClient.prototype, "send", async () => ({}));
  let mode;
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    if (mode === "timeout") throw new DOMException("private invitation detail", "TimeoutError");
    if (mode === "invalid") return Response.json({ choices: [{ message: { content: "private invitation detail" } }] });
    return Response.json({ error: { message: "private invitation detail" } }, { status: 429 });
  });
  for (const [failure, code] of [["limited", "AI_RATE_LIMITED"], ["timeout", "AI_TIMEOUT"], ["invalid", "AI_INVALID_OUTPUT"]]) {
    mode = failure;
    const started = await request(extraction, "POST /events/extract", { body: { sourceType: "text", text: "Dinner" } });
    const payload = { userId: user, id: started.data.id };
    assert.equal((await extractionWorker(payload)).failed, true);
    assert.equal((await extractionWorker(payload)).failed, true);
    const result = await request(extraction, "GET /events/extract/{jobId}", { path: { jobId: payload.id } });
    assert.equal(result.data.code, code);
    assert.doesNotMatch(JSON.stringify(result), /private invitation detail/);
  }
  assert.equal(fetch.mock.callCount(), 3);
});

test("cancellation is owner-scoped, idempotent, and discards in-flight provider results", async (t) => {
  withEnvironment(t, { EVENT_EXTRACTION_PROVIDER: "groq", GROQ_API_KEY: "offline" });
  t.mock.method(SFNClient.prototype, "send", async () => ({}));
  const accepted = await request(extraction, "POST /events/extract", { body: { sourceType: "text", text: "Dinner" } });
  const path = { jobId: accepted.data.id };
  const stop = (owner) => request(extraction, "DELETE /events/extract/{jobId}", { path, owner });
  assert.equal((await stop(other)).status, 404);
  assert.equal((await stop(null)).status, 401);
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    assert.equal((await stop(user)).data.status, "cancelled");
    const content = JSON.stringify(Object.fromEntries(extractedFields.map((field) => [field, null])));
    return Response.json({ choices: [{ message: { content } }] });
  });
  const payload = { userId: user, id: path.jobId };
  assert.equal((await extractionWorker(payload)).done, true);
  assert.equal((await extractionWorker(payload)).done, true);
  assert.equal(fetch.mock.callCount(), 1);
  const stopped = await stop(user);
  assert.equal(stopped.data.status, "cancelled");
  assert.equal(stopped.data.result, undefined);
  assert.equal((await request(events, "GET /events")).data.length, 0);
});

test("PDF limits and unsupported media fail before provider requests", async () => {
  const { readPdf } = await import("../events/pdf-invitation.mjs");
  const { readDirectMedia } = await import("../events/media-extraction.mjs");
  await assert.rejects(readPdf(Buffer.from("%PDF-1.7\nbroken"), rejectNetwork), { code: "INVITATION_UNREADABLE" });
  await assert.rejects(readPdf(invitationPdf(Array(21).fill("Dinner")), rejectNetwork), /1 to 20 pages/);
  await assert.rejects(readPdf(invitationPdf(Array(5).fill(null)), rejectNetwork), /four scanned pages/);
  await assert.rejects(readDirectMedia({ sourceType: "image", mediaProvider: "groq", extension: "png" },
    Buffer.alloc(3 * 1024 ** 2)), { code: "FILE_TOO_LARGE" });
  await assert.rejects(readDirectMedia({ sourceType: "audio", mediaProvider: "groq", extension: "ogg" },
    Buffer.from("OggS invalid format")), { code: "INVITATION_UNREADABLE" });
});

test("assistant keeps event follow-ups in one owned conversation and persists only the confirmed revision", async (t) => {
  const event = await create({ venue: "Cedar Hall", description: "Bring a reusable plate." });
  const target = { kind: "event", eventId: event.id };
  const sessionId = randomUUID();
  const submit = (message, id = randomUUID()) => request(assistant, "POST /assistant/turns", {
    body: { id, sessionId, mode: "chat", target, message },
  });
  const resume = (owner) => request(assistant, "GET /assistant/sessions/{sessionId}", {
    owner, path: { sessionId: "current" }, query: { target: JSON.stringify(target) },
  });
  const save = (draftId) => request(assistant, "POST /assistant/drafts/{draftId}/confirm", { path: { draftId }, body: { confirm: true } });
  assert.equal((await resume(user)).data, null);
  const model = t.mock.method(BedrockRuntimeClient.prototype, "send", async ({ input }) => {
    const prompt = JSON.parse(input.messages[0].content[0].text);
    assert.equal(prompt.context.venue, "Cedar Hall");
    assert.equal(prompt.context.description, "Bring a reusable plate.");
    const ordinal = prompt.conversation.length;
    if (ordinal) assert.match(prompt.conversation[0].question, /3000/);
    const changes = ordinal ? { notes: "Prepare snacks at 17:00" } : { notes: "Dinner at 19:00", budget: 3000, activities: ["Dinner"] };
    return { output: { message: { content: [{ text: JSON.stringify({ answer: "Book the room, prepare food, and review the cost.", changes }) }] } } };
  });
  const first = await submit("Plan dinner for Rs. 3000.");
  assert.equal(first.status, 200);
  assert.equal((await resume(user)).data.id, sessionId);
  assert.equal((await resume(other)).status, 404);
  const revised = await submit("Add snacks at five.");
  assert.equal(revised.status, 200);
  assert.equal((await submit("Add snacks at five.", revised.data.id)).data.draftId, revised.data.draftId);
  assert.equal(model.mock.callCount(), 2);
  assert.equal((await save(first.data.draftId)).status, 409);
  assert.equal((await request(events, "GET /events/{eventId}", { path: { eventId: event.id } })).data.plan, null);
  assert.equal((await save(revised.data.draftId)).status, 200);
  assert.equal((await save(revised.data.draftId)).status, 200);
  const result = await resume(user);
  assert.equal(result.data.history.length, 2);
  assert.equal(result.data.drafts[first.data.draftId], "superseded");
  assert.equal(result.data.drafts[revised.data.draftId], "saved");
  const stored = await request(events, "GET /events/{eventId}", { path: { eventId: event.id } });
  assert.equal(stored.data.plan.notes, "Prepare snacks at 17:00");
  assert.deepEqual(stored.data.plan.activities, ["Dinner"]);
  assert.equal(stored.data.plan.budget, 3000);
});

test("seasonal and gift drafts save to the intended workspace and purchase reconciles reminders", async (t) => {
  const event = await create({ giftRequired: true });
  const festivalTarget = { kind: "festival", festivalId: "christmas", year: 2050 };
  const giftTarget = { kind: "gift", eventId: event.id };
  t.mock.method(BedrockRuntimeClient.prototype, "send", async ({ input }) => {
    const prompt = JSON.parse(input.messages[0].content[0].text);
    const festival = /christmas/i.test(prompt.context.name);
    const changes = festival ? { notes: "Decorate and prepare a meal", activities: ["Decorate"], shopping: ["Paper stars"], budget: 3000 }
      : { name: "Cookbook", recipient: "Mira", plannedBudget: 500, preference: "in-store" };
    return { output: { message: { content: [{ text: JSON.stringify({ answer: "Use the suggested plan.", changes }) }] } } };
  });
  async function proposeAndSave(target) {
    const draft = await request(assistant, "POST /assistant/turns", { body: {
      id: randomUUID(), sessionId: randomUUID(), mode: "chat", target, message: "Give me a plan.",
    } });
    assert.equal(draft.status, 200);
    assert.ok(draft.data.draftId);
    const path = { draftId: draft.data.draftId };
    assert.equal((await request(assistant, "POST /assistant/drafts/{draftId}/confirm", { path, body: { confirm: true } })).status, 200);
    return draft.data.draftId;
  }
  await proposeAndSave(festivalTarget);
  const festival = await request(festivals, "GET /festivals/{festivalId}/plan",
    { query: { year: "2050" }, path: { festivalId: "christmas" } });
  assert.equal(festival.data.plan.budget, 3000);
  assert.deepEqual(festival.data.plan.shopping, ["Paper stars"]);
  const giftId = await proposeAndSave(giftTarget);
  const [record] = (await request(gifts, "GET /gifts")).data;
  assert.equal(record.id, giftId);
  assert.equal(record.recipient, "Mira");
  assert.equal(record.eventId, event.id);
  await reconcileForEvent(user, event.id);
  const schedule = async () => (await request(reminders, "GET /reminders")).data.items.find((row) => row.type === "gift");
  assert.ok((await schedule()).scheduledFor);
  const { version, id, eventId, updatedAt, ...value } = record;
  assert.equal((await request(gifts, "PATCH /gifts/{giftId}", {
    path: { giftId }, body: { version, gift: { ...value, status: "purchased" } },
  })).status, 200);
  await reconcileForEvent(user, event.id);
  assert.equal((await schedule()).scheduledFor, null);
  assert.equal((await request(events, "GET /dashboard")).data.gifts.purchased, 1);
});

test("preference stream changes reschedule enabled reminders and stop disabled schedules", async () => {
  const event = await create({ giftRequired: true });
  const update = (version, fields) => request(profile, "PATCH /me/preferences", { body: {
    version, preferences: { ...defaultPreferences, ...fields },
  } });
  assert.equal((await update(0, { dayBefore: true, giftFrequencyDays: 3 })).status, 200);
  const processPreferences = () => streamHandler({ Records: [{ dynamodb: {
    Keys: { userId: { S: user }, sk: { S: "PROFILE#PREFERENCES" } }, SequenceNumber: "1",
  } }] });
  assert.deepEqual(await processPreferences(), { batchItemFailures: [] });
  let rows = (await request(reminders, "GET /reminders")).data.items;
  assert.ok(rows.find(({ id }) => id === "pre-day-" + event.id)?.scheduledFor);
  const rule = rows.find(({ type }) => type === "gift");
  assert.ok(rule.scheduledFor);
  const last = Date.parse("2050-12-18T03:30:00.000Z");
  const due = reminderDue({ ...rule, dailyTime: "09:00", lastSentOccurrence: new Date(last).toISOString() },
    event, [], last + 60_000, { giftFrequencyDays: 3 });
  assert.equal(new Date(due).toISOString(), "2050-12-21T03:30:00.000Z");
  assert.equal((await update(1, { eventReminders: false, giftReminders: false })).status, 200);
  assert.deepEqual(await processPreferences(), { batchItemFailures: [] });
  rows = (await request(reminders, "GET /reminders")).data.items;
  assert.ok(rows.every((row) => !row.scheduledFor));
});

test("assistant isolates public research and returns a practical answer when search fails", async (t) => {
  withEnvironment(t, { AI_PROVIDER: "groq", GROQ_API_KEY: "offline" });
  const event = await create({ venue: "Private Cedar Hall" });
  const target = { kind: "event", eventId: event.id };
  const fetch = t.mock.method(globalThis, "fetch", async (_url, request) => {
    const body = JSON.parse(request.body);
    if (body.tools) {
      assert.equal(body.tools[0].type, "browser_search");
      assert.doesNotMatch(JSON.stringify(body), /Private Cedar Hall|Aunt Meera/);
      return Response.json({ error: { message: "provider unavailable" } }, { status: 503 });
    }
    const prompt = JSON.parse(body.messages[1].content);
    assert.equal(prompt.context.venue, "Private Cedar Hall");
    assert.match(prompt.research, /unavailable/);
    assert.equal(body.response_format.json_schema.strict, true);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      answer: "Allocate INR 1000 to food and confirm availability directly.", changes: { notes: "Food allowance INR 1000" },
    }) } }] });
  });
  const result = await request(assistant, "POST /assistant/turns", { body: {
    target, mode: "chat", id: randomUUID(), sessionId: randomUUID(),
    message: "Find current entertainment and plan Aunt Meera's celebration.",
  } });
  assert.equal(result.status, 200);
  assert.equal(result.data.researchUnavailable, true);
  assert.match(result.data.text, /INR 1000/);
  assert.ok(result.data.draftId);
  assert.equal(fetch.mock.callCount(), 2);
});

test("navigation preserves longitude-first route points for the map and rejects malformed provider geometry", async (t) => {
  const origin = [77.209, 28.6139];
  const destination = [77.23, 28.62];
  let line = [origin, destination];
  t.mock.method(GeoRoutesClient.prototype, "send", async ({ input }) => {
    assert.deepEqual(input.Origin, origin);
    assert.deepEqual(input.Destination, destination);
    assert.equal(input.LegGeometryFormat, "Simple");
    return { Routes: [{ Summary: { Distance: 2900, Duration: 540 }, Legs: [{ Geometry: { LineString: line } }] }] };
  });
  const estimate = () => request(navigation, "POST /navigation/route", { body: { origin, destination, mode: "Car" } });
  const route = await estimate();
  assert.equal(route.status, 200);
  assert.deepEqual(route.data.line, [origin, destination]);
  assert.equal(route.data.seconds, 540);
  line = [origin, [77, 200]];
  assert.equal((await estimate()).status, 422);
});

test("conversation history paginates by owner, migrates surviving TTL rows and keeps receipts until deletion", async () => {
  const ids = [randomUUID(), randomUUID()].sort();
  const draftId = randomUUID();
  for (const id of ids) {
    write("Put", { TableName: "test-workspace", Item: { userId: user, sk: "ASSISTANT#SESSION#" + id, version: 1,
      expiresAt: 1, target: { kind: "event", eventId: randomUUID() },
      history: [{ question: "Saved conversation", ...(id === ids[0] && { draftId }) }] } });
  }
  const target = { kind: "event", eventId: randomUUID() };
  write("Put", { TableName: "test-workspace", Item: { userId: user, sk: "ASSISTANT#DRAFT#" + draftId,
    version: 2, status: "saved", target, expiresAt: 1 } });
  const first = await request(assistant, "GET /assistant/sessions", { query: { limit: "1" } });
  assert.equal(first.data.items[0].id, ids[0]);
  assert.equal(first.data.next, ids[0]);
  const second = await request(assistant, "GET /assistant/sessions", { query: { limit: "1", after: first.data.next } });
  assert.equal(second.data.items[0].id, ids[1]);
  assert.equal((await request(assistant, "GET /assistant/sessions", { owner: other })).data.items.length, 0);
  const key = (id) => ({ userId: user, sk: "ASSISTANT#SESSION#" + id });
  assert.equal((await getItem("test-workspace", key(ids[0]))).expiresAt, undefined);
  write("Delete", { TableName: "test-workspace", Key: { userId: user, sk: "ASSISTANT#DRAFT#" + draftId } });
  const path = { sessionId: ids[0] };
  const saved = await request(assistant, "GET /assistant/sessions/{sessionId}", { path });
  assert.equal(saved.data.drafts[draftId], "saved");
  assert.equal((await request(assistant, "DELETE /assistant/sessions/{sessionId}", { path, owner: other })).status, 404);
  assert.equal((await request(assistant, "DELETE /assistant/sessions/{sessionId}", { path })).status, 200);
  assert.equal((await request(assistant, "GET /assistant/sessions/{sessionId}", { path })).status, 404);
  assert.equal(await getItem("test-workspace", { userId: user, sk: "ASSISTANT#RECEIPT#" + draftId }), null);
});

test("same-day assistant verifies routes, commits event drafts separately and saves a selected gift in the same thread", async (t) => {
  const a = await create({ name: "First birthday", startTime: "12:00", endTime: "13:00", address: "Cedar Hall", giftRequired: false });
  const b = await create({ name: "Second birthday", startTime: "15:00", endTime: "16:00", address: "Aspen Hall", giftRequired: false });
  const target = { kind: "event", eventId: a.id };
  const sessionId = randomUUID();
  t.mock.method(GeoPlacesClient.prototype, "send", async ({ input }) => ({ ResultItems: [{
    Position: input.QueryText === "Cedar Hall" ? [77.20, 28.61] : [77.23, 28.62],
  }] }));
  t.mock.method(GeoRoutesClient.prototype, "send", async () => ({ Routes: [{
    Summary: { Distance: 2900, Duration: 1200 }, Legs: [{ Geometry: { LineString: [[77.20, 28.61], [77.23, 28.62]] } }],
  }] }));
  t.mock.method(BedrockRuntimeClient.prototype, "send", async ({ input }) => {
    const prompt = JSON.parse(input.messages[0].content[0].text);
    let output;
    if (prompt.schedule) {
      assert.equal(prompt.schedule[0].travelMinutes, 20);
      assert.equal(prompt.schedule[0].status, "feasible");
      assert.deepEqual(prompt.events.map(({ id }) => id), [a.id, b.id]);
      output = { answer: "Attend both and take the verified route. Do you need gifts?", plans: [
        { eventId: a.id, notes: "Attend lunch", activities: ["Lunch"] },
        { eventId: b.id, notes: "Attend tea", activities: ["Tea"] },
      ] };
    } else {
      assert.equal(prompt.budget, 1200);
      output = { answer: "Consider books within the budget.", choices: [{ name: "Cookbook", reason: "A practical gift", store: "" }] };
    }
    return { output: { message: { content: [{ text: JSON.stringify(output) }] } } };
  });
  const turn = (extra) => request(assistant, "POST /assistant/turns", { body: {
    target, sessionId, id: randomUUID(), mode: "chat", message: "Plan both birthdays.", ...extra,
  } });
  const confirm = (draftId) => request(assistant, "POST /assistant/drafts/{draftId}/confirm", {
    path: { draftId }, body: { confirm: true },
  });
  const draft = await turn({ eventIds: [a.id, b.id] });
  assert.equal(draft.status, 200, JSON.stringify(draft));
  assert.equal(draft.data.proposals.length, 2);
  assert.equal((await confirm(draft.data.proposals[0].draftId)).status, 200);
  assert.equal((await request(events, "GET /events/{eventId}", { path: { eventId: b.id } })).data.plan, null);
  assert.equal((await confirm(draft.data.proposals[1].draftId)).status, 200);
  const offers = await turn({ giftSearch: { eventId: b.id, category: "books", budget: 1200 } });
  assert.equal(offers.data.giftChoices[0].name, "Cookbook");
  assert.equal((await request(gifts, "GET /gifts")).data.length, 0);
  const choice = await turn({ giftChoice: { turnId: offers.data.id, index: 0 } });
  assert.equal(choice.data.proposals[0].enablesGift, true);
  assert.equal((await confirm(choice.data.proposals[0].draftId)).status, 200);
  assert.equal((await confirm(choice.data.proposals[0].draftId)).status, 200);
  const giftList = (await request(gifts, "GET /gifts")).data;
  assert.equal(giftList.length, 1);
  assert.equal(giftList[0].eventId, b.id);
  assert.equal((await request(events, "GET /events/{eventId}", { path: { eventId: b.id } })).data.giftRequired, true);
});

test("schedule feasibility reports overlaps, insufficient travel time and unavailable routes", () => {
  const previous = { id: "a", name: "First", endsAt: "2050-12-24T12:45:00.000Z" };
  const second = { id: "b", name: "Second", startsAt: "2050-12-24T13:00:00.000Z", plan: { bufferMinutes: 10 } };
  assert.equal(calculateLeg(previous, second, { seconds: 600 }).status, "conflict");
  assert.equal(calculateLeg(previous, second, null).status, "unavailable");
  assert.equal(calculateLeg({ ...previous, endsAt: "2050-12-24T13:15:00.000Z" }, second, null).status, "conflict");
});

test("disabling arrival notifications records arrival without enqueueing a notice", async () => {
  const event = await create();
  const target = [77.2, 28.6];
  const path = { eventId: event.id };
  const plan = await request(planner, "PATCH /events/{eventId}/plan", { path, body: {
    version: event.version, giftRequired: false,
    plan: { attendanceTime: null, notes: "", activities: [], checklist: [], routeDestination: target, routeMinutes: 12 },
  } });
  assert.equal(plan.status, 200, JSON.stringify(plan));
  const settings = await request(profile, "PATCH /me/preferences", { body: { version: 0, preferences: { ...defaultPreferences, arrivalNotifications: false } } });
  assert.equal(settings.status, 200);
  const arrived = await request(navigation, "POST /navigation/arrival", { body: { eventId: event.id, position: target, accuracy: 10 } });
  assert.equal(arrived.status, 200, JSON.stringify(arrived));
  assert.ok(await getItem("test-workspace", { userId: user, sk: "ARRIVAL#" + event.id }));
  assert.equal((await request(reminders, "GET /notifications")).data.some(({ type }) => type === "arrival"), false);
});

test("personal gift creation rechecks event eligibility in the write transaction", async (t) => {
  const event = await create({ giftRequired: true });
  const original = database.send.bind(database);
  t.mock.method(database, "send", async (command) => {
    if (command instanceof TransactWriteCommand && command.input.TransactItems.some(({ Put }) => Put?.Item?.sk?.startsWith("GIFT#"))) {
      const key = { userId: user, sk: "EVENT#" + event.id };
      const current = await getItem("test-events", key);
      write("Put", { TableName: "test-events", Item: { ...current, giftRequired: false, version: current.version + 1 } });
    }
    return original(command);
  });
  const result = await request(gifts, "POST /gifts", { body: {
    eventId: event.id, requestId: randomUUID(), gift: giftDetails,
  } });
  assert.equal(result.status, 409);
  assert.deepEqual((await request(gifts, "GET /gifts")).data, []);
});


test("assistant separates quota, short throttles, credentials, model access, and service failures", async (t) => {
  const configuration = { provider: "groq", model: "openai/gpt-oss-120b" };
  process.env.GROQ_API_KEY = "offline-only";
  const logs = t.mock.method(console, "warn", () => {});
  let queue = [];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    assert.ok(queue.length, "Unexpected provider retry");
    return queue.shift();
  });
  const run = () => infer({
    system: "Private owned context", input: "Private request",
    assistant: { requestId: "offline-assistant-1", deadline: Date.now() + 2200, retries: 1 },
  }, configuration);
  const limited = (window, retryAfter, remainingRequests = "10") => Response.json({
    error: { code: "rate_limit_exceeded", message: "Private details; rate limit on " + window },
  }, { status: 429, headers: {
    "retry-after": retryAfter, "x-ratelimit-remaining-requests": remainingRequests, "x-request-id": "req_dummy1",
  } });
  try {
    queue = [limited("TPD", "0")];
    await assert.rejects(run, { code: "AI_QUOTA_EXHAUSTED" });
    queue = [limited("RPM", "0", "0")];
    await assert.rejects(run, { code: "AI_QUOTA_EXHAUSTED" });
    queue = [limited("TPM", "5")];
    await assert.rejects(run, { code: "AI_RATE_LIMITED", details: { retryAfterSeconds: 5 } });
    queue = [limited("TPM", "0"), Response.json({ choices: [{ message: { content: "A plan" } }] })];
    assert.equal((await run()).text, "A plan");
    for (const [status, code, expected] of [[401, "invalid_api_key", "AI_PROVIDER_AUTH"],
      [403, "model_not_allowed", "AI_PROVIDER_MODEL"], [500, "server_error", "AI_UNAVAILABLE"]]) {
      queue = [Response.json({ error: { code, message: "Provider private details" } }, { status })];
      await assert.rejects(run, { code: expected });
    }
    assert.equal(calls, 8);
    const log = JSON.parse(logs.mock.calls[0].arguments[0]);
    assert.deepEqual([log.requestId, log.providerRequestId, log.window], ["offline-assistant-1", "req_dummy1", "TPD"]);
    assert.ok(!logs.mock.calls.some(({ arguments: args }) => args.join(" ").includes("Private")));
  } finally {
    delete process.env.GROQ_API_KEY;
  }
});

test("assistant serializes duplicate turns and skips research for ordinary planning about today", async (t) => {
  const event = await create();
  const turnId = randomUUID();
  const sessionId = randomUUID();
  const body = { id: turnId, sessionId, target: { kind: "event", eventId: event.id }, mode: "chat",
    message: "Help me plan today." };
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  process.env.AI_PROVIDER = "groq";
  process.env.GROQ_API_KEY = "offline-only";
  const calls = t.mock.method(globalThis, "fetch", async (_url, request) => {
    const content = JSON.parse(request.body);
    assert.ok(content.response_format);
    assert.equal(content.tools, undefined);
    started.resolve();
    await finish.promise;
    return Response.json({ choices: [{ message: { content: '{"answer":"Call the host first.","changes":{}}' } }] });
  });
  try {
    const first = request(assistant, "POST /assistant/turns", { body });
    await Promise.race([started.promise, first.then(({ status }) => assert.fail("Inference never started, status " + status))]);
    const overlap = await request(assistant, "POST /assistant/turns", { body });
    assert.equal(overlap.error.code, "TURN_IN_PROGRESS");
    finish.resolve();
    const done = await first;
    assert.equal(done.status, 200);
    assert.deepEqual(await request(assistant, "POST /assistant/turns", { body }), done);
    assert.equal(calls.mock.callCount(), 1);
  } finally {
    finish.resolve();
    process.env.AI_PROVIDER = "bedrock";
    delete process.env.GROQ_API_KEY;
  }
});

test("model context keeps the current request and recent turns within its byte budget", async () => {
  const { planningInput } = await import("../assistant/model-context.mjs");
  const history = Array.from({ length: 16 }, (_, index) => ({ question: "Question " + index, text: "य".repeat(3000) }));
  const data = planningInput({ request: "Plan both events", schedule: [{ status: "conflict" }] }, {
    research: "x".repeat(8000), history,
  });
  assert.ok(Buffer.byteLength(data) <= 5900);
  const actual = JSON.parse(data);
  assert.equal(actual.request, "Plan both events");
  assert.equal(actual.schedule[0].status, "conflict");
  assert.equal(actual.research, undefined);
  assert.equal(actual.conversation.length, 4);
  assert.equal(actual.conversation.at(-1).question, "Question 15");
  assert.equal(history[0].text.length, 3000);
});
