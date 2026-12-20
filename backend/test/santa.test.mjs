import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { beforeEach, mock, test } from "node:test";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

Object.assign(process.env, {
  COGNITO_USERINFO_ORIGIN: "https://cognito.example.test",
  AWS_REGION: "ap-south-1", WORKSPACE_TABLE: "test-workspace", EVENTS_TABLE: "test-events",
  AWS_ACCESS_KEY_ID: "offline-test-key", AWS_SECRET_ACCESS_KEY: "offline-test-secret",
});
const rejectNetwork = () => assert.fail("Network access is disabled in backend tests.");
mock.method(http, "request", rejectNetwork);
mock.method(https, "request", rejectNetwork);
mock.method(globalThis, "fetch", async (url, options) => {
  assert.equal(url.href, "https://cognito.example.test/oauth2/userInfo");
  const sub = options.headers.Authorization.replace(/^Bearer /, "");
  const email = accounts[sub];
  assert.ok(email, "Only test Cognito identities can call userInfo");
  return Response.json({ sub, email, email_verified: sub !== unverified ? "true" : "false" });
});

const { database } = await import("../shared/dynamo.mjs");
const { handler: santa } = await import("../santa/handler.mjs");

// In-memory DynamoDB, the same approach as application.test.mjs.
const rows = new Map();
const keyFor = ({ userId, sk }) => JSON.stringify([userId, sk]);
function matches(input) {
  const previous = rows.get(keyFor(input.Key ?? input.Item));
  const condition = input.ConditionExpression;
  if (!condition) return true;
  if (condition.startsWith("attribute_not_exists(")) return !previous;
  const [field, value] = condition.split(" = ");
  return Boolean(previous) && previous[input.ExpressionAttributeNames?.[field] ?? field] === input.ExpressionAttributeValues[value];
}
const apply = (action, input) => (action === "Put" ? rows.set(keyFor(input.Item), structuredClone(input.Item)) : rows.delete(keyFor(input.Key)));
mock.method(database, "send", async (command) => {
  const input = command.input;
  if (command instanceof TransactWriteCommand) {
    const writes = input.TransactItems.map((item) => Object.entries(item)[0]);
    assert.ok(writes.every(([, operation]) => operation.TableName === "test-workspace"), "Secret Santa only uses the workspace table.");
    const failed = writes.map(([, operation]) => !matches(operation));
    if (failed.includes(true)) throw Object.assign(new Error("cancelled"), {
      name: "TransactionCanceledException", CancellationReasons: failed.map((f) => ({ Code: f ? "ConditionalCheckFailed" : "None" })),
    });
    for (const [action, operation] of writes) apply(action, operation);
    return {};
  }
  assert.equal(input.TableName, "test-workspace", "Secret Santa only uses the workspace table.");
  if (command instanceof GetCommand) return { Item: structuredClone(rows.get(keyFor(input.Key))) };
  if (command instanceof QueryCommand) {
    const { ":user": owner, ":prefix": prefix } = input.ExpressionAttributeValues;
    return { Items: structuredClone([...rows.values()].filter((r) => r.userId === owner && r.sk.startsWith(prefix))) };
  }
  if (!matches(input)) throw Object.assign(new Error("conditional"), { name: "ConditionalCheckFailedException" });
  if (command instanceof PutCommand) apply("Put", input);
  else if (command instanceof DeleteCommand) apply("Delete", input);
  else assert.fail("Unmocked command " + command.constructor.name);
  return {};
});
beforeEach(() => rows.clear());

const organiser = "11111111-1111-4111-8111-111111111111";
const [amy, ben, cat, dev] = ["a", "b", "c", "d"].map((c) => c.repeat(8) + "-0000-4000-8000-000000000000");

const unverified = "eeeeeeee-0000-4000-8000-000000000000";
const accounts = { [organiser]: "organiser@example.com", [amy]: "amy@example.com", [ben]: "ben@example.com",
  [cat]: "cat@example.com", [dev]: "dev@example.com", [unverified]: "unverified@example.com" };

async function call(routeKey, { owner = organiser, path, body } = {}) {
  const result = await santa({
    routeKey, pathParameters: path, headers: owner ? { authorization: "Bearer " + owner } : {}, body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { requestId: "t", authorizer: owner && { jwt: { claims: { sub: owner, token_use: "access" } } } },
  });
  return { status: result.statusCode, ...JSON.parse(result.body) };
}

const settings = {
  organiserName: "Mira", name: "Office Santa", type: "Office", description: "", theme: "Classic Christmas",
  dates: { open: "", close: "", reveal: "", exchange: "2050-12-24" }, mode: "physical", budgetMin: 300, budgetMax: 1000,
  giftTheme: "", giftKind: "either", restrictions: "", delivery: "in-person", limit: 10,
  rules: { avoidPrevious: false, allowLate: false, exclusions: [] },
};

async function exchangeWithThree(overrides = {}) {
  const created = await call("POST /santa", { body: { ...settings, participants: [{ id: "p-amy", name: "Amy", email: "amy@example.com" }], ...overrides } });
  assert.equal(created.status, 201);
  const { id, code } = created.data;
  const joined = {};
  for (const [owner, name] of [[amy, "Amy"], [ben, "Ben"], [cat, "Cat"]]) {
    const result = await call("POST /santa/codes/{code}/join", { owner, path: { code }, body: { name, email: name.toLowerCase() + "@example.com" } });
    assert.equal(result.status, 200, JSON.stringify(result));
    joined[owner] = result.data.participantId;
  }
  return { id, code, joined };
}

test("people on different accounts join one exchange by code, and invitations are claimed by email", async () => {
  const { id, code, joined } = await exchangeWithThree();
  assert.equal(joined[amy], "p-amy", "Amy claims the invitation sent to her email");
  const again = await call("POST /santa/codes/{code}/join", { owner: ben, path: { code }, body: { name: "Ben", email: "ben@example.com" } });
  assert.equal(again.data.participantId, joined[ben], "joining twice is harmless");
  const preview = await call("GET /santa/codes/{code}", { owner: dev, path: { code: code.toLowerCase() } });
  assert.equal(preview.data.name, "Office Santa");
  assert.equal(preview.data.participants, undefined, "a preview never lists participants");
  const stolen = await call("POST /santa/codes/{code}/join", { owner: dev, path: { code }, body: { name: "X", email: "amy@example.com" } });
  assert.equal(stolen.error.code, "EMAIL_MISMATCH");
  const view = await call("GET /santa/{santaId}", { path: { santaId: id } });
  assert.equal(view.data.participants.filter((p) => p.joined).length, 3);
  assert.deepEqual((await call("GET /santa", { owner: cat })).data.map((s) => s.id), [id]);
  assert.equal((await call("GET /santa/codes/{code}", { owner: dev, path: { code: "ZZZZZZ" } })).status, 404);
});

test("the draw is private: each giver sees only their own recipient, and the organiser sees no pairs before the reveal", async () => {
  const { id, joined } = await exchangeWithThree();
  assert.equal((await call("PATCH /santa/{santaId}", { owner: amy, path: { santaId: id }, body: { action: "draw" } })).status, 403);
  const drawn = await call("PATCH /santa/{santaId}", { path: { santaId: id }, body: { action: "draw" } });
  assert.equal(drawn.data.status, "drawn");
  assert.deepEqual(drawn.data.assignments, {}, "the organiser can't see pairs");
  const receivers = new Set();
  for (const owner of [amy, ben, cat]) {
    const view = (await call("GET /santa/{santaId}", { owner, path: { santaId: id } })).data;
    const mine = joined[owner];
    assert.deepEqual(Object.keys(view.assignments), [mine], "only my own assignment is visible");
    assert.notEqual(view.assignments[mine], mine);
    receivers.add(view.assignments[mine]);
    assert.ok(view.participants.every((p) => p.id === mine || p.email === undefined), "other people's emails stay hidden");
  }
  assert.equal(receivers.size, 3, "everyone receives exactly one gift");
  assert.equal((await call("GET /santa/{santaId}", { owner: dev, path: { santaId: id } })).status, 404);
});

test("exclusions are honoured both ways, and impossible rules are reported", async () => {
  const participants = ["p-1", "p-2", "p-3", "p-4"].map((pid, i) => ({ id: pid, name: "P" + i, email: "" }));
  const created = await call("POST /santa", { body: { ...settings, participants, rules: { ...settings.rules, exclusions: [["p-1", "p-2"], ["p-3", "p-4"]] } } });
  const santaId = created.data.id;
  for (let i = 0; i < 20; i++) {
    await call("PATCH /santa/{santaId}", { path: { santaId }, body: { action: "draw" } });
    const doc = rows.get(keyFor({ userId: "SANTA#" + santaId, sk: "EXCHANGE" }));
    for (const [a, b] of [["p-1", "p-2"], ["p-3", "p-4"]]) {
      assert.notEqual(doc.assignments[a], b); assert.notEqual(doc.assignments[b], a);
    }
  }
  const tight = await call("POST /santa", { body: { ...settings, participants: participants.slice(0, 3), rules: { ...settings.rules, exclusions: [["p-1", "p-2"], ["p-1", "p-3"]] } } });
  const impossible = await call("PATCH /santa/{santaId}", { path: { santaId: tight.data.id }, body: { action: "draw" } });
  assert.equal(impossible.error.code, "NO_VALID_DRAW");
});

test("questions stay anonymous, and the digital reveal opens thank-you notes", async () => {
  const { id, joined } = await exchangeWithThree();
  const path = { santaId: id };
  await call("PATCH /santa/{santaId}", { path, body: { action: "draw" } });
  const amyView = (await call("GET /santa/{santaId}", { owner: amy, path })).data;
  const recipientId = amyView.assignments[joined[amy]];
  const recipient = Object.keys(joined).find((owner) => joined[owner] === recipientId);
  await call("PATCH /santa/{santaId}", { owner: amy, path, body: { action: "ask", text: "Favourite colour?" } });
  const received = (await call("GET /santa/{santaId}", { owner: recipient, path })).data.questions;
  assert.equal(received.length, 1);
  assert.equal(received[0].fromId, null, "the recipient can't see who asked");
  await call("PATCH /santa/{santaId}", { owner: recipient, path, body: { action: "answer", questionId: received[0].id, text: "Green" } });
  assert.equal((await call("GET /santa/{santaId}", { owner: amy, path })).data.questions[0].a, "Green");
  await call("PATCH /santa/{santaId}", { owner: recipient, path, body: { action: "updateMe", wishlist: { interests: "Hiking", colours: "Green", categories: "", dislikes: "", links: "", notes: "" } } });
  assert.equal((await call("GET /santa/{santaId}", { owner: amy, path })).data.participants.find((p) => p.id === recipientId).wishlist.interests, "Hiking",
    "my recipient's wishlist is visible to me");
  assert.equal((await call("PATCH /santa/{santaId}", { owner: recipient, path, body: { action: "thank", text: "Thanks!" } })).error.code, "WRONG_STAGE");
  await call("PATCH /santa/{santaId}", { path, body: { action: "settings", patch: { revealMode: "digital" } } });
  const revealed = await call("PATCH /santa/{santaId}", { path, body: { action: "startReveal" } });
  assert.equal(Object.keys(revealed.data.assignments).length, 3, "after a digital reveal the organiser sees every pair");
  const recipientView = (await call("GET /santa/{santaId}", { owner: recipient, path })).data;
  assert.equal(recipientView.assignments[joined[amy]], recipientId, "the recipient now sees their Santa");
  await call("PATCH /santa/{santaId}", { owner: recipient, path, body: { action: "thank", text: "Thanks!" } });
  assert.equal((await call("GET /santa/{santaId}", { owner: amy, path })).data.thanks[0].text, "Thanks!");
});

test("only the organiser deletes an exchange, which removes its code and memberships", async () => {
  const { id, code } = await exchangeWithThree();
  assert.equal((await call("DELETE /santa/{santaId}", { owner: amy, path: { santaId: id } })).status, 403);
  assert.equal((await call("DELETE /santa/{santaId}", { path: { santaId: id } })).status, 200);
  assert.equal((await call("GET /santa/codes/{code}", { owner: dev, path: { code } })).status, 404);
  assert.deepEqual((await call("GET /santa", { owner: amy })).data, []);
  assert.equal((await call("GET /santa", { owner: null })).status, 401);
});

test("input is validated before anything is saved", async () => {
  const bad = await call("POST /santa", { body: { ...settings, budgetMin: 900, budgetMax: 100, participants: [] } });
  assert.equal(bad.status, 422);
  const extra = await call("POST /santa", { body: { ...settings, participants: [], admin: true } });
  assert.equal(extra.status, 422);
  assert.equal(rows.size, 0);
});


test("an unverified account or a different verified email cannot claim a pending invitation", async () => {
  const { data } = await call("POST /santa", {
    body: { ...settings, participants: [{ id: "pending-amy", name: "Amy", email: "amy@example.com" }] },
  });
  const join = (owner, email) => call("POST /santa/codes/{code}/join", {
    owner, body: { name: "Amy", email }, path: { code: data.code },
  });
  assert.equal((await join(dev, "amy@example.com")).error.code, "EMAIL_MISMATCH");
  assert.equal((await join(unverified, "unverified@example.com")).error.code, "VERIFIED_EMAIL_REQUIRED");
  assert.equal((await join(amy, "amy@example.com")).data.participantId, "pending-amy");
});

test("retrying create returns the same exchange and a removed member loses access", async () => {
  const requestId = crypto.randomUUID();
  const body = { ...settings, participants: [], requestId };
  const [first, second] = await Promise.all([call("POST /santa", { body }), call("POST /santa", { body })]);
  assert.ok(first.data.id);
  assert.equal(first.data.id, second.data.id);
  assert.equal((await call("POST /santa", { body: { ...body, name: "Different exchange" } })).status, 409);
  const { id, code } = first.data;
  const { data: { participantId } } = await call("POST /santa/codes/{code}/join", {
    owner: amy, path: { code }, body: { name: "Amy", email: "amy@example.com" },
  });
  const path = { santaId: id };
  assert.equal((await call("PATCH /santa/{santaId}", { path, body: { action: "removeParticipant", participantId } })).status, 200);
  assert.equal(rows.has(keyFor({ userId: amy, sk: "SANTA#" + id })), false);
  assert.equal((await call("GET /santa/{santaId}", { owner: amy, path })).status, 404);
});

test("redraw avoids the immediately previous assignments and locks participants after reveal", async () => {
  const { id, joined } = await exchangeWithThree({ rules: { ...settings.rules, avoidPrevious: true } });
  const path = { santaId: id };
  const act = (body) => call("PATCH /santa/{santaId}", { path, body });
  assert.equal((await act({ action: "draw" })).status, 200);
  const key = keyFor({ userId: "SANTA#" + id, sk: "EXCHANGE" });
  const previous = rows.get(key).assignments;
  assert.equal((await act({ action: "draw" })).status, 200);
  for (const [giver, receiver] of Object.entries(rows.get(key).assignments)) assert.notEqual(receiver, previous[giver]);
  await act({ action: "settings", patch: { revealMode: "manual" } });
  assert.equal((await act({ action: "startReveal" })).status, 200);
  assert.equal((await act({ action: "removeParticipant", participantId: joined[amy] })).status, 409);
});
