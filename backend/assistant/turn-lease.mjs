import { randomUUID } from "node:crypto";
import { DeleteCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { database } from "../shared/dynamo.mjs";
import { HttpError } from "../shared/http.mjs";
import { table, workspaceKey } from "../shared/workspace.mjs";

export async function withTurnLease(userId, sessionId, requestId, run) {
  const key = workspaceKey(userId, "ASSISTANT#TURN-LEASE#" + sessionId);
  const leaseId = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  try {
    await database.send(new PutCommand({
      TableName: table, Item: { ...key, leaseId, expiresAt: now + 35 },
      ConditionExpression: "attribute_not_exists(sk) OR expiresAt <= :now",
      ExpressionAttributeValues: { ":now": now },
    }));
  } catch (error) {
    if (error.name !== "ConditionalCheckFailedException") throw error;
    throw new HttpError(409, "TURN_IN_PROGRESS", "A request is already in progress for this conversation. Wait for it to finish.");
  }
  try {
    return await run();
  } finally {
    try {
      await database.send(new DeleteCommand({
        TableName: table, Key: key, ConditionExpression: "leaseId = :lease",
        ExpressionAttributeValues: { ":lease": leaseId },
      }));
    } catch (error) {
      if (error.name !== "ConditionalCheckFailedException") {
        console.warn(JSON.stringify({ message: "Assistant lease cleanup failed", requestId, error: error.name }));
      }
    }
  }
}
