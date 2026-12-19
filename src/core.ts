// JSON-RPC 2.0 wire format types

export type JsonRpcParams = unknown[] | Record<string, unknown>;

export type JsonRpcRequest = {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: JsonRpcParams;
};

export type JsonRpcSuccessResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result: unknown;
};

export type JsonRpcErrorResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  error: { code: number; message: string; data?: unknown };
};

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

// Type helpers

type Promisify<T> = T extends (...args: any[]) => Promise<any>
  ? T
  : T extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : T;

export type PromisifyMethods<T extends object> = {
  [K in keyof T]: Promisify<T[K]>;
};

type Notify<T> = T extends (...args: infer A) => any ? (...args: A) => void : never;

export type NotifyMethods<T extends object> = {
  [K in keyof T]: Notify<T[K]>;
};

// Proxy handler reserved properties that should not be proxied to remote calls
export const RESERVED_PROPS = new Set(["then", "toJSON"]);

// Protocol error codes for onError callbacks
export type RpcProtocolErrorCode =
  | "PARSE_ERROR" // malformed JSON on transport
  | "INVALID_MESSAGE" // non-object message received
  | "UNROUTABLE_MESSAGE" // message is neither request nor response
  | "INVALID_RESPONSE" // response fails structural validation
  | "NULL_RESPONSE_ID" // response has null/undefined ID
  | "UNKNOWN_RESPONSE_ID" // no pending call for response ID
  | "HANDLER_ERROR" // service method threw
  | "SEND_FAILED"; // transport.send threw

export class RpcProtocolError extends Error {
  readonly code: RpcProtocolErrorCode;

  constructor(code: RpcProtocolErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RpcProtocolError";
    this.code = code;
    Object.setPrototypeOf(this, RpcProtocolError.prototype);
  }
}

export type RpcHandlerOptions = {
  onError?: (err: RpcProtocolError) => void;
  /** Select the public representation of a handler failure. Must return synchronously. */
  serializeError?: (error: unknown, method: string) => JsonRpcErrorResponse["error"];
};

/**
 * Type guard to check if a given object is a valid JSON-RPC response.
 */
export function isJsonRpcResponse(res: unknown): res is JsonRpcResponse {
  if (typeof res !== "object" || res === null) return false;
  const obj = res as Record<string, unknown>;
  if (obj.jsonrpc !== "2.0") return false;
  if (
    !("id" in obj) ||
    (typeof obj.id !== "string" && typeof obj.id !== "number" && obj.id !== null)
  )
    return false;

  if ("result" in res) {
    return !("error" in res);
  } else if ("error" in res) {
    const error = (res as JsonRpcErrorResponse).error;
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "number" &&
      "message" in error &&
      typeof error.message === "string"
    );
  }

  return false;
}

/**
 * Error class thrown when a remote method returns a JSON-RPC error.
 */
export class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(message: string, code: number, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
    Object.setPrototypeOf(this, RpcError.prototype);
  }
}

/**
 * Create a JsonRpcRequest. If idGenerator is not provided, the request will have no id field.
 */
export function createRequest(
  method: string,
  params?: JsonRpcParams,
  idGenerator?: () => number | string,
): JsonRpcRequest {
  const req: JsonRpcRequest = {
    jsonrpc: "2.0",
    method,
  };

  if (idGenerator) {
    req.id = idGenerator();
  }

  if (params !== undefined && (!Array.isArray(params) || params.length > 0)) {
    req.params = params;
  }

  return req;
}

function isStructuredParams(params: unknown): params is JsonRpcParams {
  return Array.isArray(params) || (typeof params === "object" && params !== null);
}

/**
 * Type guard to check if a given object is a valid JSON-RPC 2.0 request.
 * Accepts omitted params, by-position params (array), or by-name params (object).
 */
export function isJsonRpcRequest(req: unknown): req is JsonRpcRequest {
  if (typeof req !== "object" || req === null || Array.isArray(req)) return false;
  const r = req as Record<string, unknown>;
  if (r.jsonrpc !== "2.0" || typeof r.method !== "string") return false;
  if (
    "id" in r &&
    r.id !== undefined &&
    typeof r.id !== "string" &&
    typeof r.id !== "number" &&
    r.id !== null
  ) {
    return false;
  }
  return r.params === undefined || isStructuredParams(r.params);
}

export function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  const error: { code: number; message: string; data?: unknown } = {
    code,
    message,
  };
  if (data !== undefined) {
    error.data = data;
  }
  return { jsonrpc: "2.0", id, error };
}

export function successResponse(
  id: string | number | null,
  result: unknown,
): JsonRpcSuccessResponse {
  return { jsonrpc: "2.0", id, result: result === undefined ? null : result };
}

export function extractError(err: unknown): {
  code: number;
  message: string;
  data?: unknown;
} {
  const obj = typeof err === "object" && err !== null ? (err as Record<string, unknown>) : null;
  const code = obj && typeof obj.code === "number" ? obj.code : -32000;
  const message = obj && typeof obj.message === "string" ? obj.message : "";
  const data = obj && "data" in obj ? obj.data : undefined;
  return { code, message, data };
}

/**
 * Process a single JSON-RPC request object. Returns a response or null for notifications.
 */
export async function processSingleRequest(
  body: unknown,
  service: any, // any: dynamic dispatch with arbitrary method signatures
  options?: RpcHandlerOptions,
): Promise<JsonRpcResponse | null> {
  if (!isJsonRpcRequest(body)) {
    return errorResponse(null, -32600, "Invalid Request");
  }

  const isNotification = !("id" in body) || body.id === undefined;
  const id = body.id ?? null;
  const { method, params } = body;

  // Reject rpc.-prefixed methods (spec-reserved), Object.prototype methods (security),
  // and non-function service properties. Notifications never produce a response.
  if (
    method.startsWith("rpc.") ||
    method in Object.prototype ||
    typeof service[method] !== "function"
  ) {
    return isNotification ? null : errorResponse(id, -32601, "Method not found");
  }

  try {
    const result =
      params === undefined
        ? await service[method]()
        : Array.isArray(params)
          ? await service[method](...params)
          : await service[method](params);
    return isNotification ? null : successResponse(id, result);
  } catch (err) {
    options?.onError?.(
      new RpcProtocolError("HANDLER_ERROR", `Handler for "${method}" threw`, {
        cause: err,
      }),
    );
    if (isNotification) return null;
    const { code, message, data } = options?.serializeError
      ? options.serializeError(err, method)
      : extractError(err);
    return errorResponse(id, code, message, data);
  }
}

/**
 * Transport-agnostic JSON-RPC 2.0 processor.
 * Takes parsed JSON body and a service object, returns response(s) or null.
 */
export async function processRpc<T>(
  body: unknown,
  service: T,
  options?: RpcHandlerOptions,
): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
  // Primitives (not object, not array)
  if (typeof body !== "object" || body === null) {
    return errorResponse(null, -32600, "Invalid Request");
  }

  // Array → batch
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return errorResponse(null, -32600, "Invalid Request");
    }

    const results = await Promise.all(
      body.map((item) => processSingleRequest(item, service, options)),
    );

    // Filter out nulls (notifications produce no response)
    const responses = results.filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) return null;
    return responses;
  }

  // Single request
  return processSingleRequest(body, service, options);
}
