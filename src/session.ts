import {
  createRequest,
  isJsonRpcResponse,
  processRpc,
  RpcError,
  RpcProtocolError,
} from "./core.js";
import type {
  CallArgs,
  JsonRpcParams,
  MethodName,
  MethodResult,
  NotificationName,
  NotifyArgs,
  RpcCaller,
  RpcContract,
  RpcHandler,
  RpcHandlerOptions,
} from "./core.js";

export { RpcError, RpcProtocolError } from "./core.js";
export type { RpcProtocolErrorCode } from "./core.js";

// Message-oriented transport for bidirectional connections
export type RpcTransport = {
  send(message: string): void;
  onMessage(handler: (message: string) => void): void;
  onClose(handler: (reason?: Error) => void): void;
  close(): void;
};

export type RpcSessionOptions = RpcHandlerOptions & {
  // In bidirectional RPC, both sides send requests with an `id` field that the
  // peer echoes back in its response. JSON-RPC IDs are shared on the wire — if
  // both sides independently pick the same ID, responses become ambiguous and
  // there is no way to recover. The `role` option solves this by assigning each
  // side a non-overlapping ID range: initiators count up (1, 2, 3…) and
  // acceptors count down (-1, -2, -3…), guaranteeing zero collisions by
  // construction. Higher-level helpers (e.g. newWebSocketRpcSession) set this
  // automatically; only callers using RpcSession with a raw transport need to
  // provide it.
  role?: "initiator" | "acceptor"; // default: 'initiator'
};

export type RpcHandlerInput<TRemote extends RpcContract<TRemote> = Record<never, never>> =
  | RpcHandler
  | ((session: RpcSession<TRemote>) => RpcHandler);

type PendingCall = {
  resolve: (value: any) => void;
  reject: (reason: unknown) => void;
};

class RpcSessionImpl {
  private handler: RpcHandler | undefined;
  private nextId: number;
  private readonly idStep: number;
  private readonly pendingCalls = new Map<number | string, PendingCall>();
  private closed = false;
  private readonly onError?: (err: RpcProtocolError) => void;
  private readonly handlerOptions: RpcHandlerOptions | undefined;
  private readonly closeHandlers: Array<() => void> = [];

  constructor(
    private readonly transport: RpcTransport,
    options?: RpcSessionOptions,
  ) {
    const role = options?.role ?? "initiator";
    this.onError = options?.onError;
    this.nextId = role === "initiator" ? 1 : -1;
    this.idStep = role === "initiator" ? 1 : -1;
    this.handlerOptions = options;
  }

  start(handler: RpcHandler | undefined): void {
    this.handler = handler;

    this.transport.onMessage((message: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch (err) {
        this.onError?.(
          new RpcProtocolError("PARSE_ERROR", "Failed to parse JSON-RPC message", { cause: err }),
        );
        return;
      }

      if (typeof parsed !== "object" || parsed === null) {
        this.onError?.(
          new RpcProtocolError("INVALID_MESSAGE", "Received non-object JSON-RPC message"),
        );
        return;
      }

      // Route: has "method" → incoming request
      if ("method" in parsed) {
        void this.handleIncomingRequest(parsed);
        return;
      }

      // Route: has "result" or "error" → incoming response
      if ("result" in parsed || "error" in parsed) {
        this.handleIncomingResponse(parsed);
        return;
      }

      // Neither request nor response
      this.onError?.(
        new RpcProtocolError("UNROUTABLE_MESSAGE", "Received unroutable JSON-RPC message"),
      );
    });

    this.transport.onClose((reason?: Error) => {
      if (this.closed) return;
      this.closed = true;
      const closeError = reason ?? new Error("Connection closed");
      for (const [, pending] of this.pendingCalls) {
        pending.reject(closeError);
      }
      this.pendingCalls.clear();
      for (const closeHandler of this.closeHandlers) {
        closeHandler();
      }
    });
  }

  call(method: string, params?: JsonRpcParams): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error("Session is closed"));
    }

    const id = this.nextId;
    this.nextId += this.idStep;
    const req = createRequest(method, params, () => id);

    return new Promise((resolve, reject) => {
      this.pendingCalls.set(id, { resolve, reject });
      try {
        this.transport.send(JSON.stringify(req));
      } catch (err) {
        this.pendingCalls.delete(id);
        reject(err);
      }
    });
  }

  notify(method: string, params?: JsonRpcParams): void {
    if (this.closed) {
      this.onError?.(
        new RpcProtocolError("SEND_FAILED", "Cannot send notification: session is closed", {
          method,
        }),
      );
      return;
    }

    const req = createRequest(method, params);
    try {
      this.transport.send(JSON.stringify(req));
    } catch (err) {
      this.onError?.(
        new RpcProtocolError("SEND_FAILED", "Failed to send JSON-RPC notification", {
          cause: err,
          method,
        }),
      );
    }
  }

  private async handleIncomingRequest(parsed: unknown): Promise<void> {
    let response: unknown;
    try {
      response = await processRpc(parsed, this.handler, this.handlerOptions);
    } catch (err) {
      this.onError?.(
        new RpcProtocolError("HANDLER_ERROR", "Failed to process JSON-RPC request", { cause: err }),
      );
      return;
    }
    if (response === null) return;

    try {
      this.transport.send(JSON.stringify(response));
    } catch (err) {
      this.onError?.(
        new RpcProtocolError("SEND_FAILED", "Failed to send JSON-RPC response", { cause: err }),
      );
    }
  }

  private handleIncomingResponse(parsed: unknown): void {
    if (!isJsonRpcResponse(parsed)) {
      const error = new RpcProtocolError("INVALID_RESPONSE", "Received invalid JSON-RPC response");
      if (typeof parsed === "object" && parsed !== null && "id" in parsed) {
        const id = parsed.id;
        if (typeof id === "string" || typeof id === "number") {
          const pending = this.pendingCalls.get(id);
          if (pending) {
            this.pendingCalls.delete(id);
            pending.reject(error);
          }
        }
      }
      this.onError?.(error);
      return;
    }

    const id = parsed.id;
    if (id === null || id === undefined) {
      this.onError?.(
        new RpcProtocolError("NULL_RESPONSE_ID", "Received response with null/undefined ID"),
      );
      return;
    }

    const pending = this.pendingCalls.get(id);
    if (!pending) {
      this.onError?.(
        new RpcProtocolError("UNKNOWN_RESPONSE_ID", `Received response for unknown ID: ${id}`),
      );
      return;
    }

    this.pendingCalls.delete(id);

    if ("error" in parsed) {
      const { code, message, data } = parsed.error;
      pending.reject(new RpcError(message, code, data));
      return;
    }

    pending.resolve(parsed.result);
  }

  onClose(handler: () => void): void {
    if (this.closed) {
      handler();
      return;
    }
    this.closeHandlers.push(handler);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const closeError = new Error("Session closed");
    for (const [, pending] of this.pendingCalls) {
      pending.reject(closeError);
    }
    this.pendingCalls.clear();
    for (const h of this.closeHandlers) {
      h();
    }
    this.transport.close();
  }
}

// Public interface that wraps RpcSessionImpl and hides implementation details
// (even from JavaScript with no type enforcement).
export class RpcSession<TRemote extends RpcContract<TRemote> = Record<never, never>>
  implements RpcCaller<TRemote>, Disposable
{
  #impl: RpcSessionImpl;

  constructor(
    transport: RpcTransport,
    handler?: RpcHandlerInput<TRemote>,
    options?: RpcSessionOptions,
  ) {
    this.#impl = new RpcSessionImpl(transport, options);
    const resolvedHandler = typeof handler === "function" ? handler(this) : handler;
    this.#impl.start(resolvedHandler);
  }

  call<K extends MethodName<TRemote>>(
    method: K,
    ...args: CallArgs<TRemote, K>
  ): Promise<MethodResult<TRemote, K>> {
    return this.#impl.call(method, args[0] as JsonRpcParams | undefined) as Promise<
      MethodResult<TRemote, K>
    >;
  }

  notify<K extends NotificationName<TRemote>>(method: K, ...args: NotifyArgs<TRemote, K>): void {
    this.#impl.notify(method, args[0] as JsonRpcParams | undefined);
  }

  onClose(handler: () => void): void {
    this.#impl.onClose(handler);
  }

  close(): void {
    this.#impl.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }
}
