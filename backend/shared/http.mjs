export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function response(statusCode, payload) {
  return {
    statusCode,
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
    body: JSON.stringify(payload),
  };
}

export const success = (data, status = 200) => response(status, { data });

export function bodyOf(request) {
  try {
    return JSON.parse(request.isBase64Encoded
      ? Buffer.from(request.body ?? "", "base64").toString("utf8")
      : request.body ?? "");
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Send a JSON request body.");
  }
}

export function validate(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    throw new HttpError(422, "VALIDATION_ERROR", fields[0]?.message ?? "Check the supplied fields.", fields);
  }
  return parsed.data;
}

export function authenticated(handler) {
  return async (request) => {
    const requestId = request.requestContext?.requestId;
    try {
      const claims = request.requestContext?.authorizer?.jwt?.claims;
      if (typeof claims?.sub !== "string" || !claims.sub || claims.token_use !== "access") {
        throw new HttpError(401, "AUTH_REQUIRED", "A valid account access token is required.");
      }
      return await handler(request, claims.sub);
    } catch (error) {
      if (error instanceof HttpError) {
        const result = response(error.status, {
          error: { code: error.code, message: error.message, details: error.details, requestId },
        });
        if (error.status === 429 && Number.isSafeInteger(error.details?.retryAfterSeconds)) {
          result.headers["retry-after"] = String(error.details.retryAfterSeconds);
        }
        return result;
      }
      if (["ThrottlingException", "ProvisionedThroughputExceededException", "TransactionInProgressException"].includes(error.name)) {
        return response(503, { error: { code: "SERVICE_BUSY", message: "The service is busy. Try again.", requestId } });
      }
      console.error(JSON.stringify({ error: error.name, requestId }));
      return response(500, {
        error: { code: "INTERNAL_ERROR", message: "The service could not complete this request.", requestId },
      });
    }
  };
}
