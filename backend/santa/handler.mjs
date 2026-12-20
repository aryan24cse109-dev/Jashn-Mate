import { createHash, randomUUID } from "node:crypto";
import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { database } from "../shared/dynamo.mjs";
import { authenticated, bodyOf, HttpError, success } from "../shared/http.mjs";
import {
  actionSchema, applyAction, codePattern, createExchange, createSchema, join as joinParticipant, joinSchema, newCode,
  parse, previewOf, roleOf, SantaError, summaryFor, viewFor,
} from "../shared/santa.mjs";
import { listRecords, publicRecord, readRecord, saveRecord, table, versionGuard, workspaceKey } from "../shared/workspace.mjs";

// An exchange is shared by several accounts, so it lives under its own partition rather than one user's.
// Cognito subjects are UUIDs, so these partition names never collide with a user's records.
const exchangeKey = (id) => ["SANTA#" + id, "EXCHANGE"];
const codeKey = (code) => ["SANTACODE#" + code, "CODE"];
const memberSk = (id) => "SANTA#" + id;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const today = () => new Date().toISOString().slice(0, 10);

const notFound = () => new HttpError(404, "SANTA_NOT_FOUND", "This Secret Santa was not found.");

function asHttp(error) {
  if (error instanceof SantaError) return new HttpError(error.status, error.code, error.message);
  return error;
}

async function verifiedEmail(request, userId) {
  const origin = process.env.COGNITO_USERINFO_ORIGIN;
  if (!origin) throw new HttpError(503, "SANTA_SIGNUP_UNAVAILABLE", "Secret Santa registration is unavailable.");
  const authorization = request.headers?.authorization ?? request.headers?.Authorization;
  if (!/^Bearer [^\s]+$/i.test(authorization ?? "")) {
    throw new HttpError(401, "AUTH_REQUIRED", "Sign in again to join Secret Santa.");
  }
  let profile;
  try {
    const response = await fetch(new URL("/oauth2/userInfo", origin), {
      headers: { Authorization: authorization }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(401, "AUTH_REQUIRED", "Sign in again to join Secret Santa.");
    }
    if (!response.ok) throw new Error("User information unavailable");
    profile = await response.json();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "SANTA_SIGNUP_UNAVAILABLE", "Could not check your account email. Try again shortly.");
  }
  if (profile?.sub !== userId || ![true, "true"].includes(profile.email_verified)
      || typeof profile.email !== "string" || !profile.email) {
    throw new HttpError(403, "VERIFIED_EMAIL_REQUIRED", "Join with an account that has a verified email.");
  }
  return profile.email.trim().toLowerCase();
}

function checkSize(doc) {
  if (Buffer.byteLength(JSON.stringify(doc)) > 350_000) {
    throw new HttpError(422, "SANTA_STORAGE_LIMIT", "This exchange has reached its storage limit. Shorten wishlist text or contact your organiser.");
  }
}

const memberDelete = (userId, exchangeId) => ({
  Delete: { TableName: table, Key: workspaceKey(userId, memberSk(exchangeId)) },
});

async function readExchange(id) {
  if (!uuid.test(id ?? "")) throw notFound();
  const row = await readRecord(...exchangeKey(id));
  if (!row) throw notFound();
  const { version, ...doc } = publicRecord(row);
  return { doc, version };
}

function memberPut(userId, exchangeId) {
  return { Put: { TableName: table, Item: { ...workspaceKey(userId, memberSk(exchangeId)), exchangeId, version: 1 } } };
}

/** Read, change and save with a version check, retrying when someone else saved first. */
async function update(id, change) {
  for (let attempt = 0; ; attempt++) {
    const { doc, version } = await readExchange(id);
    const { result, writes = [] } = change(doc);
    try {
      checkSize(doc);
      await saveRecord(...exchangeKey(id), doc, version, undefined, writes);
      return result;
    } catch (error) {
      if (!(error instanceof HttpError && error.code === "VERSION_CONFLICT") || attempt >= 2) throw error;
    }
  }
}

async function create(userId, body) {
  const { requestId, ...input } = parse(createSchema, body);
  const requestKey = requestId && "SANTA_REQUEST#" + requestId;
  const fingerprint = requestKey && createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const replay = async () => {
    const prior = requestKey && await readRecord(userId, requestKey);
    if (!prior) return null;
    if (prior.fingerprint !== fingerprint) throw new HttpError(409, "REQUEST_ID_CONFLICT", "Start a new request to create a different exchange.");
    return viewFor((await readExchange(prior.exchangeId)).doc, userId);
  };
  const prior = await replay();
  if (prior) return prior;
  const id = randomUUID();
  const now = new Date().toISOString();
  for (let attempt = 0; ; attempt++) {
    const code = newCode();
    const doc = createExchange(input, { ownerId: userId, id, code, now });
    const codeItem = { TableName: table, Item: { ...workspaceKey(...codeKey(code)), exchangeId: id, version: 1 }, ...versionGuard(0) };
    try {
      const writes = [{ Put: codeItem }, memberPut(userId, id)];
      if (requestKey) writes.push({ Put: {
        TableName: table,
        Item: { ...workspaceKey(userId, requestKey), exchangeId: id, fingerprint, version: 1,
          expiresAt: Math.floor(Date.now() / 1000) + 86_400 },
        ...versionGuard(0),
      } });
      await saveRecord(...exchangeKey(id), doc, 0, undefined, writes);
      return viewFor(doc, userId);
    } catch (error) {
      if (!(error instanceof HttpError && error.code === "VERSION_CONFLICT")) throw error;
      const existing = await replay();
      if (existing) return existing;
      if (attempt >= 4) throw error;
    }
  }
}

async function exchangeIdForCode(code) {
  const value = String(code ?? "").toUpperCase();
  if (!codePattern.test(value)) throw new HttpError(404, "CODE_NOT_FOUND", "No Secret Santa matches that code.");
  const row = await readRecord(...codeKey(value));
  if (!row) throw new HttpError(404, "CODE_NOT_FOUND", "No Secret Santa matches that code.");
  return row.exchangeId;
}

async function list(userId) {
  const members = await listRecords(userId, "SANTA#");
  const docs = await Promise.all(members.map((row) => readRecord(...exchangeKey(row.exchangeId))));
  return docs.filter(Boolean).map((row) => summaryFor(publicRecord(row), userId))
    .filter((summary) => summary.role.organiser || summary.role.participantId);
}

async function remove(userId, id) {
  const { doc, version } = await readExchange(id);
  if (!roleOf(doc, userId).organiser) throw new HttpError(403, "ORGANISER_ONLY", "Only the organiser can delete this event.");
  const [pk, sk] = exchangeKey(id);
  const [codePk, codeSk] = codeKey(doc.code);
  const members = new Set([userId, ...doc.participants.map((person) => person.userId).filter(Boolean)]);
  try {
    await database.send(new TransactWriteCommand({
      TransactItems: [
        { Delete: { TableName: table, Key: workspaceKey(pk, sk), ...versionGuard(version) } },
        { Delete: { TableName: table, Key: workspaceKey(codePk, codeSk) } },
        ...Array.from(members, (member) => memberDelete(member, id)),
      ],
    }));
  } catch (error) {
    if (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") {
      throw new HttpError(409, "VERSION_CONFLICT", "The exchange changed. Refresh and try again.");
    }
    throw error;
  }
  return { deleted: true };
}

export const handler = authenticated(async (request, userId) => {
  try {
    const id = request.pathParameters?.santaId;
    switch (request.routeKey) {
      case "GET /santa":
        return success(await list(userId));
      case "POST /santa":
        return success(await create(userId, bodyOf(request)), 201);
      case "GET /santa/{santaId}":
        return success(viewFor((await readExchange(id)).doc, userId));
      case "PATCH /santa/{santaId}": {
        const input = parse(actionSchema, bodyOf(request));
        return success(await update(id, (doc) => {
          const removed = input.action === "removeParticipant"
            ? doc.participants.find((person) => person.id === input.participantId) : null;
          applyAction(doc, userId, input, new Date().toISOString());
          const writes = removed?.userId && removed.userId !== doc.organiserId ? [memberDelete(removed.userId, id)] : [];
          return { result: viewFor(doc, userId), writes };
        }));
      }
      case "DELETE /santa/{santaId}":
        return success(await remove(userId, id));
      case "GET /santa/codes/{code}": {
        const { doc } = await readExchange(await exchangeIdForCode(request.pathParameters?.code));
        return success(previewOf(doc, userId, today()));
      }
      case "POST /santa/codes/{code}/join": {
        const input = parse(joinSchema, bodyOf(request));
        const exchangeId = await exchangeIdForCode(request.pathParameters?.code);
        const email = await verifiedEmail(request, userId);
        if (input.email.toLowerCase() !== email) {
          throw new HttpError(403, "EMAIL_MISMATCH", "Sign in with the verified email you want to use for this exchange.");
        }
        return success(await update(exchangeId, (doc) => {
          const wasMember = Boolean(roleOf(doc, userId).me);
          const participantId = joinParticipant(doc, userId, { ...input, email }, today());
          return { result: { id: exchangeId, participantId }, writes: wasMember ? [] : [memberPut(userId, exchangeId)] };
        }));
      }
      default:
        throw new HttpError(404, "ROUTE_NOT_FOUND", "This route was not found.");
    }
  } catch (error) {
    throw asHttp(error);
  }
});
