import { createHash, randomUUID } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { z } from "zod";
import { authenticated, bodyOf, HttpError, success, validate } from "../shared/http.mjs";
import { visionImageLimit } from "./media-extraction.mjs";
import { deadline, publicJob, putJob, readJob, retention, updateJob } from "./extraction-jobs.mjs";

const s3 = new S3Client({});
const workflows = new SFNClient({});
const bucket = process.env.UPLOAD_BUCKET;
const types = {
  image: { "image/jpeg": "jpg", "image/png": "png" },
  pdf: { "application/pdf": "pdf" },
  audio: {
    "audio/webm": "webm", "audio/ogg": "ogg", "audio/wav": "wav",
    "audio/x-wav": "wav", "audio/wave": "wav", "audio/vnd.wave": "wav", "audio/mpeg": "mp3", "audio/mp4": "mp4", "audio/x-m4a": "m4a", "audio/m4a": "m4a",
  },
};
const limits = { image: process.env.IMAGE_EXTRACTION_PROVIDER === "groq" ? visionImageLimit : 8 * 1024 ** 2, pdf: 20 * 1024 ** 2, audio: 20 * 1024 ** 2 };
const reserveSchema = z.strictObject({
  sourceType: z.enum(["audio", "image", "pdf"]),
  contentType: z.string().min(1).max(80),
  size: z.int().positive(),
});
const startSchema = z.discriminatedUnion("sourceType", [
  z.strictObject({ sourceType: z.literal("text"), text: z.string().trim().min(1).max(8000), requestId: z.uuid().optional() }),
  z.strictObject({ sourceType: z.enum(["audio", "image", "pdf"]), uploadId: z.uuid(), purpose: z.literal("notes").optional() })
    .refine((input) => !input.purpose || input.sourceType === "audio"),
]);

const digest = (value) => createHash("sha256").update(value).digest("hex");
const workflowName = (userId, id) => digest(JSON.stringify([userId, id]));

async function reserveUpload(userId, input) {
  const { sourceType, contentType, size } = input;
  const extension = Object.hasOwn(types[sourceType], contentType) ? types[sourceType][contentType] : null;
  if (!extension) throw new HttpError(415, "UNSUPPORTED_FILE", "This file type is not supported.");
  if (size > limits[sourceType]) {
    throw new HttpError(413, "FILE_TOO_LARGE", "This file exceeds the upload size limit.");
  }
  const id = randomUUID();
  const key = "incoming/" + id + "." + extension;
  const upload = await createPresignedPost(s3, {
    Bucket: bucket, Key: key, Expires: 300, Fields: { "Content-Type": contentType },
    Conditions: [["eq", "$Content-Type", contentType], ["content-length-range", size, size]],
  });
  await putJob({
    userId, id, sourceType, contentType, size, extension, key, executionName: workflowName(userId, id),
    status: "awaiting_upload", reservationUntil: Date.now() + 10 * 60_000, expiresAt: retention(),
  });
  return success({ id, ...upload }, 201);
}

async function start(userId, request) {
  let job;
  if (request.sourceType === "text") {
    const id = request.requestId ?? randomUUID();
    const textDigest = digest(request.text);
    job = {
      userId, id, sourceType: "text", text: request.text, textDigest, executionName: workflowName(userId, id),
      status: "queued", deadlineAt: deadline(), expiresAt: retention(),
    };
    try {
      await putJob(job);
    } catch (error) {
      if (error.name !== "ConditionalCheckFailedException" || !request.requestId) throw error;
      job = await readJob(userId, request.requestId);
      if (job.sourceType !== "text" || (job.textDigest ? job.textDigest !== textDigest : job.text && job.text !== request.text)) {
        throw new HttpError(409, "JOB_REQUEST_MISMATCH", "Start a new request for this invitation.");
      }
    }
  } else {
    job = await readJob(userId, request.uploadId);
    if (job.sourceType !== request.sourceType) {
      throw new HttpError(422, "UPLOAD_MISMATCH", "Select a file that matches the input method.");
    }
    if (job.status === "awaiting_upload") {
      if (job.reservationUntil <= Date.now()) {
        throw new HttpError(410, "UPLOAD_EXPIRED", "The upload expired. Upload the invitation again.");
      }
      job = await updateJob(userId, job.id, { status: "queued", deadlineAt: deadline(), ...(request.purpose && { purpose: request.purpose }) }, "awaiting_upload");
    }
  }

  if (request.sourceType === "audio" && job.purpose !== request.purpose) {
    throw new HttpError(409, "JOB_PURPOSE_MISMATCH", "Upload the recording again to start a transcription.");
  }
  if (job.status === "queued" && job.deadlineAt > Date.now()) {
    try {
      await workflows.send(new StartExecutionCommand({
        stateMachineArn: process.env.EXTRACTION_WORKFLOW,
        name: job.executionName ?? job.id,
        input: JSON.stringify({ userId, id: job.id }),
      }));
    } catch (error) {
      if (error.name !== "ExecutionAlreadyExists") throw error;
    }
  }
  return success(publicJob(job), 202);
}

async function cancel(userId, id) {
  let job = await readJob(userId, id);
  // The worker may transition from queued to processing between the read and the write.
  for (let attempt = 0; attempt < 2 && ["awaiting_upload", "queued", "processing"].includes(job.status); attempt++) {
    job = await updateJob(userId, id, { status: "cancelled" }, job.status, true);
  }
  return success(publicJob(job));
}

export const handler = authenticated(async (request, userId) => {
  switch (request.routeKey) {
    case "GET /events/extract/capabilities":
      return success({ imageMaxBytes: limits.image });
    case "POST /uploads/presign":
      return reserveUpload(userId, validate(reserveSchema, bodyOf(request)));
    case "POST /events/extract":
      return start(userId, validate(startSchema, bodyOf(request)));
    case "GET /events/extract/{jobId}": {
      const id = validate(z.uuid(), request.pathParameters?.jobId);
      return success(publicJob(await readJob(userId, id)));
    }
    case "DELETE /events/extract/{jobId}":
      return cancel(userId, validate(z.uuid(), request.pathParameters?.jobId));
    default:
      throw new HttpError(404, "ROUTE_NOT_FOUND", "This route was not found.");
  }
});
