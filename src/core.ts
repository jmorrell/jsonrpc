// JSON & JSON-RPC 2.0 wire format types

export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { [key: string]: JsonValue | undefined };
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export type JsonRpcParams = JsonValue[] | JsonObject;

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

// Optional zero-dependency decoders / codecs

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly message: string;
      readonly code?: number;
      readonly data?: JsonValue;
    };

export type Decoder<T> = (input: JsonValue | undefined) => ParseResult<T>;

export type MethodCodecs<Req, Res> = {
  readonly decodeParams?: Decoder<Req>;
  readonly decodeResult?: Decoder<Res>;
};

export type NotificationCodecs<Params> = {
  readonly decodeParams?: Decoder<Params>;
};

// Standalone typed RPC descriptors

// JSON-RPC 2.0 §4.2: params must be a structured value (object/array) or omitted.
export type RpcParams = object | void;

export type Method<Req extends RpcParams = void, Res = void> = {
  readonly kind: "method";
  readonly name: string;
  readonly decodeParams?: Decoder<Req>;
  readonly decodeResult?: Decoder<Res>;
  readonly _req?: (req: Req) => void;
  readonly _res?: () => Res;
};

export type Notification<Params extends RpcParams = void> = {
  readonly kind: "notification";
  readonly name: string;
  readonly decodeParams?: Decoder<Params>;
  readonly _params?: (params: Params) => void;
};

export type AnyMethod = Method<any, any>;
export type AnyNotification = Notification<any>;
export type RpcDescriptor = AnyMethod | AnyNotification;
export type RpcContract = Record<string, RpcDescriptor>;

function assertValidDescriptorName(name: string): void {
  if (name.length === 0) {
    throw new Error("RPC descriptor name must be a non-empty string");
  }
  if (name.startsWith("rpc.")) {
    throw new Error(`RPC descriptor name "${name}" cannot start with reserved prefix "rpc."`);
  }
}

/**
 * Declare a standalone request/response JSON-RPC method descriptor.
 */
export function method<Req extends RpcParams = void, Res = void>(
  name: string,
  codecs?: MethodCodecs<Req, Res>,
): Method<Req, Res> {
  assertValidDescriptorName(name);
  const descriptor: {
    kind: "method";
    name: string;
    decodeParams?: Decoder<Req>;
    decodeResult?: Decoder<Res>;
  } = { kind: "method", name };
  if (codecs?.decodeParams) {
    descriptor.decodeParams = codecs.decodeParams;
  }
  if (codecs?.decodeResult) {
    descriptor.decodeResult = codecs.decodeResult;
  }
  return Object.freeze(descriptor);
}

/**
 * Declare a standalone fire-and-forget JSON-RPC notification descriptor.
 */
export function notification<Params extends RpcParams = void>(
  name: string,
  codecs?: NotificationCodecs<Params>,
): Notification<Params> {
  assertValidDescriptorName(name);
  const descriptor: {
    kind: "notification";
    name: string;
    decodeParams?: Decoder<Params>;
  } = { kind: "notification", name };
  if (codecs?.decodeParams) {
    descriptor.decodeParams = codecs.decodeParams;
  }
  return Object.freeze(descriptor);
}

// Caller & handler helper types

export type MethodParams<D> = D extends Method<infer Req, any> ? Req : never;
export type MethodResult<D> = D extends Method<any, infer Res> ? Res : never;
export type NotificationParams<D> = D extends Notification<infer Params> ? Params : never;

export type CallArgs<D extends AnyMethod> = [MethodParams<D>] extends [void]
  ? []
  : undefined extends MethodParams<D>
    ? [params?: MethodParams<D>]
    : [params: MethodParams<D>];

export type NotifyArgs<D extends AnyNotification> = [NotificationParams<D>] extends [void]
  ? []
  : undefined extends NotificationParams<D>
    ? [params?: NotificationParams<D>]
    : [params: NotificationParams<D>];

export type AllowedMethods<TRemote extends RpcContract> = Extract<
  TRemote[keyof TRemote],
  AnyMethod
>;

export type AllowedNotifications<TRemote extends RpcContract> = Extract<
  TRemote[keyof TRemote],
  AnyNotification
>;

export type RpcCaller<TRemote extends RpcContract = RpcContract> = {
  call<D extends AllowedMethods<TRemote>>(
    descriptor: D,
    ...args: CallArgs<D>
  ): Promise<MethodResult<D>>;
  notify<D extends AllowedNotifications<TRemote>>(descriptor: D, ...args: NotifyArgs<D>): void;
};

export type MethodHandler<D> =
  D extends Method<infer Req, infer Res>
    ? [Req] extends [void]
      ? () => Res | Promise<Res>
      : (params: Req) => Res | Promise<Res>
    : never;

export type NotificationHandler<D> =
  D extends Notification<infer Params>
    ? [Params] extends [void]
      ? () => void | Promise<void>
      : (params: Params) => void | Promise<void>
    : never;

export type HandlersFor<C extends RpcContract> = {
  [K in keyof C]: C[K] extends AnyMethod ? MethodHandler<C[K]> : NotificationHandler<C[K]>;
};

// Flat-object server handler registration

const RPC_HANDLER_BRAND = Symbol("RpcHandler");

type RegisteredHandler = {
  readonly descriptor: RpcDescriptor;
  readonly fn: (params: any) => unknown;
};

export type RpcHandler = {
  readonly [RPC_HANDLER_BRAND]: true;
  readonly entries: ReadonlyMap<string, RegisteredHandler>;
};

/**
 * Create a server-side RPC handler from a contract of descriptors and a flat
 * object of handler functions. Missing or extra keys are caught at compile time.
 */
export function createRpcHandler<C extends RpcContract>(
  contract: C,
  handlers: HandlersFor<C>,
): RpcHandler {
  const entries = new Map<string, RegisteredHandler>();
  for (const key of Object.keys(contract)) {
    const descriptor = contract[key];
    const fn = handlers[key];
    if (typeof fn !== "function") {
      throw new Error(`Missing RPC handler for "${key}" (${descriptor.name})`);
    }
    if (entries.has(descriptor.name)) {
      throw new Error(`Duplicate RPC method name: "${descriptor.name}"`);
    }
    entries.set(descriptor.name, { descriptor, fn: fn as (params: any) => unknown });
  }
  return Object.freeze({ [RPC_HANDLER_BRAND]: true as const, entries });
}

// Protocol error codes for onError callbacks
export type RpcProtocolErrorCode =
  | "PARSE_ERROR" // malformed JSON on transport
  | "INVALID_MESSAGE" // non-object message received
  | "UNROUTABLE_MESSAGE" // message is neither request nor response
  | "INVALID_RESPONSE" // response fails structural or decoder validation
  | "INVALID_PARAMS" // notification params failed validation
  | "METHOD_MISMATCH" // received notification for a request/response method
  | "NULL_RESPONSE_ID" // response has null/undefined ID
  | "UNKNOWN_RESPONSE_ID" // no pending call for response ID
  | "HANDLER_ERROR" // service method threw
  | "SEND_FAILED"; // transport.send threw

export class RpcProtocolError extends Error {
  readonly code: RpcProtocolErrorCode;
  readonly method?: string;

  constructor(
    code: RpcProtocolErrorCode,
    message: string,
    options?: { cause?: unknown; method?: string },
  ) {
    super(message, options);
    this.name = "RpcProtocolError";
    this.code = code;
    this.method = options?.method;
    Object.setPrototypeOf(this, RpcProtocolError.prototype);
  }
}

export type RpcHandlerContext =
  | { kind: "request"; method: string }
  | { kind: "batch"; methods: string[] };

export type RpcHandlerOptions = {
  onError?: (err: RpcProtocolError) => void;
  /** Select the public representation of a handler failure. Must return synchronously. */
  serializeError?: (error: unknown, method: string) => JsonRpcErrorResponse["error"];
  middleware?: <T>(context: RpcHandlerContext, next: () => Promise<T>) => Promise<T>;
  /** Control whether incoming array params are accepted ("any", default) or rejected ("named-only"). */
  paramsMode?: "any" | "named-only";
};

/**
 * Type guard to check if a given object is a valid JSON-RPC response.
 */
export function isJsonRpcResponse(res: unknown): res is JsonRpcResponse {
  if (typeof res !== "object" || res === null) return false;
  if (!("jsonrpc" in res) || res.jsonrpc !== "2.0") return false;
  if (
    !("id" in res) ||
    (typeof res.id !== "string" && typeof res.id !== "number" && res.id !== null)
  ) {
    return false;
  }

  if ("result" in res) {
    return !("error" in res);
  } else if ("error" in res) {
    const error = res.error;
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
  methodName: string,
  params?: JsonRpcParams,
  idGenerator?: () => number | string,
): JsonRpcRequest {
  const req: JsonRpcRequest = {
    jsonrpc: "2.0",
    method: methodName,
  };

  if (idGenerator) {
    req.id = idGenerator();
  }

  if (params !== undefined) {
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
  return (
    "jsonrpc" in req &&
    req.jsonrpc === "2.0" &&
    "method" in req &&
    typeof req.method === "string" &&
    (!("id" in req) ||
      req.id === undefined ||
      typeof req.id === "string" ||
      typeof req.id === "number" ||
      req.id === null) &&
    (!("params" in req) || req.params === undefined || isStructuredParams(req.params))
  );
}

export function errorResponse(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  const error: JsonRpcErrorResponse["error"] = {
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

export function extractError(err: unknown): JsonRpcErrorResponse["error"] {
  const obj = typeof err === "object" && err !== null ? err : null;
  const code = obj && "code" in obj && typeof obj.code === "number" ? obj.code : -32000;
  const message = obj && "message" in obj && typeof obj.message === "string" ? obj.message : "";
  const data = obj && "data" in obj ? obj.data : undefined;
  return { code, message, data };
}

/**
 * Process a single JSON-RPC request object. Returns a response or null for notifications.
 */
export async function processSingleRequest(
  body: unknown,
  handler: RpcHandler | undefined,
  options?: RpcHandlerOptions,
): Promise<JsonRpcResponse | null> {
  if (!isJsonRpcRequest(body)) {
    return errorResponse(null, -32600, "Invalid Request");
  }

  const isNotification = !("id" in body) || body.id === undefined;
  const id = body.id ?? null;
  const { method: methodName, params } = body;

  // Reject rpc.-prefixed methods (spec-reserved) and unregistered methods.
  // Notifications never produce a response.
  const entry = methodName.startsWith("rpc.") ? undefined : handler?.entries.get(methodName);
  if (!entry) {
    return isNotification ? null : errorResponse(id, -32601, "Method not found");
  }

  // Enforce descriptor kind (method vs notification) at runtime.
  if (isNotification && entry.descriptor.kind === "method") {
    options?.onError?.(
      new RpcProtocolError("METHOD_MISMATCH", `Received notification for method "${methodName}"`, {
        method: methodName,
      }),
    );
    return null;
  }
  if (!isNotification && entry.descriptor.kind === "notification") {
    return errorResponse(id, -32601, "Method not found");
  }

  const invoke = async (): Promise<JsonRpcResponse | null> => {
    if (options?.paramsMode === "named-only" && Array.isArray(params)) {
      if (isNotification) {
        options.onError?.(
          new RpcProtocolError(
            "INVALID_PARAMS",
            `Expected named object params for "${methodName}"`,
            { method: methodName },
          ),
        );
        return null;
      }
      return errorResponse(id, -32602, "Invalid params");
    }

    let handlerArg: unknown = params === undefined ? undefined : params;
    const decodeParams = entry.descriptor.decodeParams;
    if (decodeParams) {
      const decoded = decodeParams(params);
      if (!decoded.ok) {
        if (isNotification) {
          options?.onError?.(
            new RpcProtocolError("INVALID_PARAMS", decoded.message, { method: methodName }),
          );
          return null;
        }
        return errorResponse(id, decoded.code ?? -32602, decoded.message, decoded.data);
      }
      handlerArg = decoded.value === undefined ? undefined : decoded.value;
    }

    try {
      const result = await entry.fn(handlerArg);
      return isNotification ? null : successResponse(id, result);
    } catch (err) {
      options?.onError?.(
        new RpcProtocolError("HANDLER_ERROR", `Handler for "${methodName}" threw`, {
          cause: err,
          method: methodName,
        }),
      );
      if (isNotification) return null;
      const { code, message, data } = options?.serializeError
        ? options.serializeError(err, methodName)
        : extractError(err);
      return errorResponse(id, code, message, data);
    }
  };

  return options?.middleware
    ? options.middleware({ kind: "request", method: methodName }, invoke)
    : invoke();
}

/**
 * Transport-agnostic JSON-RPC 2.0 processor.
 * Takes parsed JSON body and an RpcHandler, returns response(s) or null.
 */
export async function processRpc(
  body: unknown,
  handler: RpcHandler | undefined,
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

    let results: Array<JsonRpcResponse | null>;
    if (body.length === 1) {
      // Preserve the array response while exposing the single validated method to middleware.
      results = [await processSingleRequest(body[0], handler, options)];
    } else {
      const innerOptions = options?.middleware ? { ...options, middleware: undefined } : options;
      const processBatch = () =>
        Promise.all(body.map((item) => processSingleRequest(item, handler, innerOptions)));
      const methods = body.filter(isJsonRpcRequest).map(({ method: name }) => name);
      results = options?.middleware
        ? await options.middleware({ kind: "batch", methods }, processBatch)
        : await processBatch();
    }

    // Filter out nulls (notifications produce no response)
    const responses = results.filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) return null;
    return responses;
  }

  // Single request
  return processSingleRequest(body, handler, options);
}
