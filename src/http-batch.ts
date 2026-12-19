import type {
  AllowedMethods,
  AllowedNotifications,
  CallArgs,
  Decoder,
  JsonRpcParams,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonValue,
  MethodResult,
  NotifyArgs,
  RpcCaller,
  RpcContract,
  RpcHandler,
  RpcHandlerOptions,
} from "./core.js";
import {
  createRequest,
  errorResponse,
  isJsonRpcResponse,
  processRpc,
  RpcError,
  RpcProtocolError,
} from "./core.js";

// --- Server: HTTP batch handler ---

/**
 * HTTP wrapper around processRpc. Takes a Request, returns a Response.
 */
export async function newHttpBatchRpcResponse(
  request: Request,
  handler: RpcHandler,
  options?: RpcHandlerOptions,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const text = await request.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Response(JSON.stringify(errorResponse(null, -32700, "Parse error")), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const result = await processRpc(parsed, handler, options);

  if (result === null) {
    return new Response(null, { status: 204 });
  }

  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

// --- Client: HTTP batch session ---

// Client transport abstraction — takes serialized JSON body, returns serialized JSON response
export type RpcRequestFn = (body: string) => Promise<string>;

export type RpcFetchOptions = {
  url: string;
  getHeaders?(): Record<string, string> | Promise<Record<string, string>> | undefined;
};

export type RpcClientOptions =
  | string
  | ((RpcFetchOptions | { transport: RpcRequestFn }) & {
      getHeaders?: never;
    })
  | (RpcFetchOptions & { transport?: never });

export type HttpBatchRpcSession<TRemote extends RpcContract = RpcContract> = RpcCaller<TRemote> &
  Disposable;

/**
 * Create a fetch-based RpcRequestFn.
 */
function fetchTransport(options: RpcFetchOptions): RpcRequestFn {
  return async (body: string): Promise<string> => {
    const headers = options.getHeaders ? await options.getHeaders() : {};
    const res = await fetch(options.url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...headers,
      },
      body,
    });
    if (!res.ok) {
      let message = `Request failed (HTTP ${res.status}).`;
      if (
        res.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() === "application/json"
      ) {
        const errorBody: unknown = await res.json().catch(() => null);
        if (
          typeof errorBody === "object" &&
          errorBody !== null &&
          "error" in errorBody &&
          typeof errorBody.error === "string" &&
          errorBody.error.trim()
        ) {
          message = errorBody.error;
        }
      }
      throw new RpcError(message, res.status);
    }
    return res.text();
  };
}

type PendingCall = {
  id: number | string;
  method: string;
  decodeResult?: Decoder<any>;
  resolve: (value: any) => void;
  reject: (reason: unknown) => void;
};

function settleCallResult(call: PendingCall, result: unknown): void {
  if (call.decodeResult) {
    const decoded = call.decodeResult(result as JsonValue);
    if (!decoded.ok) {
      call.reject(
        new RpcProtocolError("INVALID_RESPONSE", decoded.message, { method: call.method }),
      );
      return;
    }
    call.resolve(decoded.value);
    return;
  }
  call.resolve(result);
}

/**
 * Create a typed JSON-RPC 2.0 client with auto-batching over HTTP.
 */
export function newHttpBatchRpcSession<TRemote extends RpcContract = RpcContract>(
  options: RpcClientOptions,
): HttpBatchRpcSession<TRemote> {
  let transport: RpcRequestFn;

  if (typeof options === "string") {
    transport = fetchTransport({ url: options });
  } else if ("transport" in options && options.transport !== undefined) {
    transport = options.transport;
  } else {
    transport = fetchTransport(options);
  }

  let nextId = 1;
  let pendingCalls: PendingCall[] = [];
  let pendingRequests: JsonRpcRequest[] = [];
  let flushScheduled = false;

  function scheduleFlush() {
    if (!flushScheduled) {
      flushScheduled = true;
      setTimeout(flush, 0);
    }
  }

  async function flush() {
    const calls = pendingCalls;
    const requests = pendingRequests;
    pendingCalls = [];
    pendingRequests = [];
    flushScheduled = false;

    if (requests.length === 0) return;

    const isSingleRequest = requests.length === 1;
    const body = isSingleRequest ? JSON.stringify(requests[0]) : JSON.stringify(requests);

    try {
      const responseText = await transport(body);
      if (calls.length === 0) return;

      const parsed: unknown = JSON.parse(responseText);

      if (isSingleRequest) {
        const call = calls[0];
        if (!isJsonRpcResponse(parsed)) {
          call.reject(new TypeError("Not a valid JSON-RPC 2.0 response"));
          return;
        }
        if (parsed.id !== call.id) {
          call.reject(new RpcError("Response ID does not match request ID", -32000));
          return;
        }
        if ("error" in parsed) {
          const { code, message, data } = parsed.error;
          call.reject(new RpcError(message, code, data));
        } else {
          settleCallResult(call, parsed.result);
        }
      } else {
        if (isJsonRpcResponse(parsed) && "error" in parsed) {
          const { code, message, data } = parsed.error;
          const err = new RpcError(message, code, data);
          for (const call of calls) {
            call.reject(err);
          }
          return;
        }

        if (!Array.isArray(parsed)) {
          const err = new TypeError("Expected array response for batch request");
          for (const call of calls) {
            call.reject(err);
          }
          return;
        }

        const responseMap = new Map<string | number, JsonRpcResponse>();
        for (const res of parsed) {
          if (isJsonRpcResponse(res) && res.id !== null) {
            responseMap.set(res.id, res);
          }
        }

        for (const call of calls) {
          const res = responseMap.get(call.id);
          if (!res) {
            call.reject(new RpcError("No response received for request", -32000));
            continue;
          }
          if ("error" in res) {
            const { code, message, data } = res.error;
            call.reject(new RpcError(message, code, data));
          } else {
            settleCallResult(call, res.result);
          }
        }
      }
    } catch (err) {
      for (const call of calls) {
        call.reject(err);
      }
    }
  }

  return {
    call<D extends AllowedMethods<TRemote>>(
      descriptor: D,
      ...args: CallArgs<D>
    ): Promise<MethodResult<D>> {
      const id = nextId++;
      const req = createRequest(descriptor.name, args[0] as JsonRpcParams | undefined, () => id);
      pendingRequests.push(req);
      return new Promise<MethodResult<D>>((resolve, reject) => {
        pendingCalls.push({
          id,
          method: descriptor.name,
          decodeResult: descriptor.decodeResult,
          resolve,
          reject,
        });
        scheduleFlush();
      });
    },

    notify<D extends AllowedNotifications<TRemote>>(descriptor: D, ...args: NotifyArgs<D>): void {
      const req = createRequest(descriptor.name, args[0] as JsonRpcParams | undefined);
      pendingRequests.push(req);
      scheduleFlush();
    },

    [Symbol.dispose](): void {},
  };
}

export { RpcError, RpcProtocolError } from "./core.js";
