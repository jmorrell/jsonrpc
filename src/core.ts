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

// Optional zero-dependency decoders

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly message: string;
      readonly code?: number;
      readonly data?: unknown;
    };

export type Decoder<T> = (input: unknown) => ParseResult<T>;

export type DecoderMap = Readonly<Record<string, Decoder<any> | undefined>>;

// Pure-type RPC contracts

// JSON-RPC 2.0 §4.2: params must be a structured value (object/array) or omitted.
export type RpcParams = object | void;

type EmptyMap = Record<never, never>;

type IsAny<T> = 0 extends 1 & T ? true : false;

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

type NonJsonStructuredObject =
  | ((...args: never[]) => unknown)
  | Date
  | RegExp
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | { toJSON(...args: never[]): string | number | boolean | null };

type ContractSection<C, K extends "methods" | "notifications"> = K extends keyof C
  ? [NonNullable<C[K]>] extends [never]
    ? EmptyMap
    : NonNullable<C[K]>
  : EmptyMap;

type FnParams<F> = F extends (...args: infer Args) => unknown
  ? Args["length"] extends 0
    ? void
    : Args extends [(infer P)?]
      ? 0 extends Args["length"]
        ? P | undefined
        : P
      : never
  : never;

type FnResult<F> = F extends (...args: any[]) => infer R ? Awaited<R> : never;

type IsValidParam<P> =
  IsAny<P> extends true
    ? true
    : [P] extends [never]
      ? false
      : [Exclude<P, undefined>] extends [RpcParams]
        ? [Extract<Exclude<P, undefined>, NonJsonStructuredObject>] extends [never]
          ? true
          : false
        : false;

type ValidateMap<
  M,
  Kind extends "method" | "notification",
  ExcludedKeys extends PropertyKey = never,
> = {
  readonly [K in keyof M]: K extends "" | `rpc.${string}` | ExcludedKeys
    ? never
    : M[K] extends (...args: any[]) => infer R
      ? IsValidParam<FnParams<M[K]>> extends true
        ? Kind extends "notification"
          ? [Awaited<R>] extends [void]
            ? M[K]
            : never
          : M[K]
        : never
      : never;
};

/**
 * Pure-type RPC contract constraint. Supports contracts with `methods`, `notifications`,
 * or both, including TypeScript `interface` definitions without index signatures.
 */
export type RpcContract<C = unknown> = unknown extends C
  ? {
      readonly methods?: object;
      readonly notifications?: object;
    }
  : {
      readonly methods?: ValidateMap<ContractSection<C, "methods">, "method">;
      readonly notifications?: ValidateMap<
        ContractSection<C, "notifications">,
        "notification",
        keyof ContractSection<C, "methods">
      >;
    };

export type MethodName<C> = Extract<keyof ContractSection<C, "methods">, string>;

export type NotificationName<C> = Extract<keyof ContractSection<C, "notifications">, string>;

type ArgsTuple<P> =
  IsAny<P> extends true
    ? [params?: any]
    : [P] extends [void]
      ? []
      : undefined extends P
        ? [params?: P]
        : [params: P];

export type MethodParams<C, K extends MethodName<C>> = FnParams<ContractSection<C, "methods">[K]>;

export type MethodResult<C, K extends MethodName<C>> = FnResult<ContractSection<C, "methods">[K]>;

export type NotificationParams<C, K extends NotificationName<C>> = FnParams<
  ContractSection<C, "notifications">[K]
>;

export type CallArgs<C, K extends MethodName<C>> =
  IsUnion<K> extends true ? [never] : ArgsTuple<MethodParams<C, K>>;

export type NotifyArgs<C, K extends NotificationName<C>> =
  IsUnion<K> extends true ? [never] : ArgsTuple<NotificationParams<C, K>>;

export type RpcCaller<TRemote extends RpcContract<TRemote> = EmptyMap> = {
  call<K extends MethodName<TRemote>>(
    method: K,
    ...args: CallArgs<TRemote, K>
  ): Promise<MethodResult<TRemote, K>>;
  notify<K extends NotificationName<TRemote>>(method: K, ...args: NotifyArgs<TRemote, K>): void;
};

type HandlerFn<F, R> = (...args: ArgsTuple<FnParams<F>>) => R | Promise<R>;

export type RpcHandlers<C> = ([MethodName<C>] extends [never]
  ? { readonly methods?: Record<string, never> }
  : {
      readonly methods: {
        [K in MethodName<C>]: HandlerFn<
          ContractSection<C, "methods">[K],
          FnResult<ContractSection<C, "methods">[K]>
        >;
      };
    }) &
  ([NotificationName<C>] extends [never]
    ? { readonly notifications?: Record<string, never> }
    : {
        readonly notifications: {
          [K in NotificationName<C>]: HandlerFn<ContractSection<C, "notifications">[K], void>;
        };
      });

export type ParamDecoders<C> = {
  readonly [K in MethodName<C> | NotificationName<C>]?: Decoder<
    K extends MethodName<C>
      ? MethodParams<C, K>
      : K extends NotificationName<C>
        ? NotificationParams<C, K>
        : never
  >;
};

export type ResultDecoders<C> = {
  readonly [K in MethodName<C>]?: Decoder<MethodResult<C, K>>;
};

export type CreateRpcHandlerOptions<C> = {
  readonly decoders?: ParamDecoders<C>;
};

// Server handler registration

const RPC_HANDLER_BRAND = Symbol("RpcHandler");

type RegisteredHandler = {
  readonly kind: "method" | "notification";
  readonly fn: (...args: unknown[]) => unknown;
  readonly decodeParams?: Decoder<unknown>;
};

export type RpcHandler = {
  readonly [RPC_HANDLER_BRAND]: true;
  readonly entries: ReadonlyMap<string, RegisteredHandler>;
};

function assertValidMethodName(name: string): void {
  if (name.length === 0) {
    throw new Error("RPC method name must be a non-empty string");
  }
  if (name.startsWith("rpc.")) {
    throw new Error(`RPC method name "${name}" cannot start with reserved prefix "rpc."`);
  }
}

function assertPlainObject(
  value: unknown,
  label: string,
): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`RPC ${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(
      `RPC ${label} must be a plain object, not a class instance. Pass an explicit object map so prototype or internal methods are not silently skipped or exposed.`,
    );
  }
}

export function lookupDecoder(
  decoders: DecoderMap | undefined,
  name: string,
): Decoder<unknown> | undefined {
  return decoders && Object.hasOwn(decoders, name) ? decoders[name] : undefined;
}

export function validateResultDecoders(decoders: DecoderMap | undefined): DecoderMap | undefined {
  if (!decoders) return undefined;
  assertPlainObject(decoders, "resultDecoders");
  for (const name of Object.keys(decoders)) {
    const decoder = decoders[name];
    if (decoder !== undefined && typeof decoder !== "function") {
      throw new Error(`RPC result decoder for "${name}" must be a function`);
    }
  }
  return decoders;
}

export function decodeCallResult(
  method: string,
  result: unknown,
  decodeResult?: Decoder<unknown>,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: RpcProtocolError } {
  if (!decodeResult) return { ok: true, value: result };
  try {
    const decoded = decodeResult(result);
    if (!decoded.ok) {
      return {
        ok: false,
        error: new RpcProtocolError("INVALID_RESPONSE", decoded.message, { method }),
      };
    }
    return { ok: true, value: decoded.value };
  } catch (err) {
    return {
      ok: false,
      error: new RpcProtocolError(
        "INVALID_RESPONSE",
        err instanceof Error ? err.message : "Result decoder threw",
        { cause: err, method },
      ),
    };
  }
}

/**
 * Create a server-side RPC handler from a pure-type contract and plain `methods` /
 * `notifications` handler maps. Every own enumerable key on `methods` and
 * `notifications` is exposed as an RPC endpoint; pass plain object literals (not
 * class instances) so TypeScript checks missing and extra keys at compile time.
 */
export function createRpcHandler<C extends RpcContract<C>>(
  handlers: RpcHandlers<C>,
  options?: CreateRpcHandlerOptions<C>,
): RpcHandler {
  const entries = new Map<string, RegisteredHandler>();
  const decoders = options?.decoders as DecoderMap | undefined;
  if (decoders !== undefined) {
    assertPlainObject(decoders, "decoders");
  }

  const register = (group: unknown, kind: "method" | "notification"): void => {
    if (group === undefined) return;
    assertPlainObject(group, kind === "method" ? "methods" : "notifications");
    for (const name of Object.keys(group)) {
      assertValidMethodName(name);
      if (entries.has(name)) {
        throw new Error(`Duplicate RPC name: "${name}"`);
      }
      const fn = group[name];
      if (typeof fn !== "function") {
        throw new Error(`Missing RPC handler function for "${name}"`);
      }
      const decodeParams = lookupDecoder(decoders, name);
      if (decodeParams !== undefined && typeof decodeParams !== "function") {
        throw new Error(`RPC decoder for "${name}" must be a function`);
      }
      entries.set(name, {
        kind,
        fn: fn as (...args: unknown[]) => unknown,
        decodeParams,
      });
    }
  };

  const raw = handlers as {
    readonly methods?: unknown;
    readonly notifications?: unknown;
  };
  register(raw.methods, "method");
  register(raw.notifications, "notification");

  if (decoders) {
    for (const name of Object.keys(decoders)) {
      if (decoders[name] !== undefined && !entries.has(name)) {
        throw new Error(`RPC decoder provided for unregistered name "${name}"`);
      }
    }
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
  | "HANDLER_ERROR" // service method, decoder, or middleware threw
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

function serializeHandlerFailure(
  err: unknown,
  methodName: string,
  id: string | number | null,
  isNotification: boolean,
  options?: RpcHandlerOptions,
): JsonRpcErrorResponse | null {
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

  // Enforce method vs notification kind at runtime.
  if (isNotification && entry.kind === "method") {
    options?.onError?.(
      new RpcProtocolError("METHOD_MISMATCH", `Received notification for method "${methodName}"`, {
        method: methodName,
      }),
    );
    return null;
  }
  if (!isNotification && entry.kind === "notification") {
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

    try {
      let handlerArg: unknown = params;
      if (entry.decodeParams) {
        const decoded = entry.decodeParams(params);
        if (!decoded.ok) {
          if (isNotification) {
            options?.onError?.(
              new RpcProtocolError("INVALID_PARAMS", decoded.message, { method: methodName }),
            );
            return null;
          }
          return errorResponse(id, decoded.code ?? -32602, decoded.message, decoded.data);
        }
        handlerArg = decoded.value;
      }

      const result = handlerArg === undefined ? await entry.fn() : await entry.fn(handlerArg);
      return isNotification ? null : successResponse(id, result);
    } catch (err) {
      return serializeHandlerFailure(err, methodName, id, isNotification, options);
    }
  };

  if (!options?.middleware) {
    return invoke();
  }

  try {
    return await options.middleware({ kind: "request", method: methodName }, invoke);
  } catch (err) {
    return serializeHandlerFailure(err, methodName, id, isNotification, options);
  }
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
    } else if (options?.middleware) {
      const innerOptions = { ...options, middleware: undefined };
      const processBatch = () =>
        Promise.all(body.map((item) => processSingleRequest(item, handler, innerOptions)));
      const methods = body.filter(isJsonRpcRequest).map(({ method: name }) => name);
      try {
        results = await options.middleware({ kind: "batch", methods }, processBatch);
      } catch (err) {
        options.onError?.(
          new RpcProtocolError("HANDLER_ERROR", "Batch middleware threw", { cause: err }),
        );
        const { code, message, data } = options.serializeError
          ? options.serializeError(err, "")
          : extractError(err);
        results = body.map((item) => {
          if (!isJsonRpcRequest(item)) return errorResponse(null, -32600, "Invalid Request");
          const isNotification = !("id" in item) || item.id === undefined;
          return isNotification ? null : errorResponse(item.id ?? null, code, message, data);
        });
      }
    } else {
      results = await Promise.all(body.map((item) => processSingleRequest(item, handler, options)));
    }

    // Filter out nulls (notifications produce no response)
    const responses = results.filter((r): r is JsonRpcResponse => r !== null);

    if (responses.length === 0) return null;
    return responses;
  }

  // Single request
  return processSingleRequest(body, handler, options);
}
