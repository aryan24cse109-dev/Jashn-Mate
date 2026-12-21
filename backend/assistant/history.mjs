import { QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { database } from "../shared/dynamo.mjs";
import { HttpError } from "../shared/http.mjs";
import { readRecord, saveRecord, table, versionGuard, workspaceKey } from "../shared/workspace.mjs";

const prefix = "ASSISTANT#SESSION#";
export const sessionKey = (id) => prefix + id;
export const draftKey = (id) => "ASSISTANT#DRAFT#" + id;
export const receiptKey = (id) => "ASSISTANT#RECEIPT#" + id;
export const draftIdsFor = (history) => [...new Set(history.flatMap((turn) =>
  turn.proposals?.map(({ draftId }) => draftId) ?? (turn.draftId ? [turn.draftId] : [])))];

function sessionData(record) {
  const { userId, sk, version, expiresAt, ...data } = record;
  return data;
}

// Conversations remain until the owner deletes them. Pending drafts retain their existing TTL.
export async function durableSession(userId, record) {
  if (!record || !Object.hasOwn(record, "expiresAt")) return record;
  const receipts = await Promise.all(draftIdsFor(record.history ?? []).map(async (id) => {
    const draft = await readRecord(userId, draftKey(id));
    if (draft?.status !== "saved" || await readRecord(userId, receiptKey(id))) return null;
    return receiptWrite(userId, id, draft.target, draft.savedAt ?? null);
  }));
  try {
    const data = sessionData(record);
    const updated = await saveRecord(userId, record.sk, data, record.version, undefined, receipts.filter(Boolean));
    return { ...updated, userId, sk: record.sk };
  } catch (error) {
    if (error.code !== "VERSION_CONFLICT") throw error;
    return readRecord(userId, record.sk);
  }
}

export function receiptWrite(userId, id, target, savedAt) {
  return { Put: { TableName: table,
    Item: { ...workspaceKey(userId, receiptKey(id)), id, target, savedAt, version: 1 },
    ...versionGuard(0) } };
}

export async function listSessions(userId, after, limit) {
  const page = await database.send(new QueryCommand({
    TableName: table, ConsistentRead: true, Limit: limit,
    KeyConditionExpression: "userId = :user AND begins_with(sk, :prefix)",
    ExpressionAttributeValues: { ":user": userId, ":prefix": prefix },
    ...(after && { ExclusiveStartKey: workspaceKey(userId, sessionKey(after)) }),
  }));
  const records = await Promise.all((page.Items ?? []).map((row) => durableSession(userId, row)));
  const items = records.filter(Boolean).map((row) => ({
    id: row.sk.slice(prefix.length), target: row.target,
    title: row.history?.[0]?.question.slice(0, 120) ?? "Conversation",
    updatedAt: row.updatedAt ?? row.history?.at(-1)?.createdAt ?? null,
  })).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return { items, next: page.LastEvaluatedKey?.sk.slice(prefix.length) ?? null };
}

export async function removeSession(userId, record) {
  const keys = draftIdsFor(record.history ?? []).flatMap((id) => [draftKey(id), receiptKey(id)]);
  try {
    await database.send(new TransactWriteCommand({
      TransactItems: [
        { Delete: { TableName: table, Key: workspaceKey(userId, record.sk), ...versionGuard(record.version) } },
        ...keys.map((sk) => ({ Delete: { TableName: table, Key: workspaceKey(userId, sk) } })),
      ],
    }));
  } catch (error) {
    if (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed") {
      throw new HttpError(409, "VERSION_CONFLICT", "The conversation changed. Reload and try again.");
    }
    throw error;
  }
}
