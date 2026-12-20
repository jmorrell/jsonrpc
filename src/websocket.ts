import { RpcSession } from "./session.js";
import type { RpcHandlerInput, RpcSessionOptions, RpcTransport } from "./session.js";
import type { RpcContract, RpcHandler, RpcHandlerOptions } from "./core.js";

export type WorkersWebSocketRpcResult<TRemote extends RpcContract<TRemote> = Record<never, never>> =
  | { readonly ok: true; readonly response: Response; readonly session: RpcSession<TRemote> }
  | { readonly ok: false; readonly response: Response };

export type RpcWebSocketOptions<TRemote extends RpcContract<TRemote> = Record<never, never>> = Omit<
  RpcSessionOptions<TRemote>,
  "role"
>;

/**
 * Adapt a WebSocket to the RpcTransport interface.
 * Handles message queuing while the socket is still connecting.
 *
 * @internal
 */
export function createWebSocketTransport(ws: WebSocket): RpcTransport {
  let messageQueue: Array<string> | null = ws.readyState === WebSocket.CONNECTING ? [] : null;

  if (messageQueue) {
    ws.addEventListener("open", () => {
      const queue = messageQueue!;
      messageQueue = null;
      for (const msg of queue) {
        ws.send(msg);
      }
    });
  }

  return {
    send(message: string): void {
      if (messageQueue) {
        messageQueue.push(message);
      } else {
        ws.send(message);
      }
    },
    onMessage(handler: (message: string) => void): void {
      ws.addEventListener("message", (event: MessageEvent) => {
        handler(typeof event.data === "string" ? event.data : String(event.data));
      });
    },
    onClose(handler: (reason?: Error) => void): void {
      ws.addEventListener("close", () => {
        handler();
      });
      ws.addEventListener("error", (_event: Event) => {
        handler(new Error("WebSocket error"));
      });
    },
    close(): void {
      ws.close();
    },
  };
}

/**
 * Handle a WebSocket upgrade request in Cloudflare Workers.
 * Creates a WebSocketPair and starts an RPC session as acceptor.
 *
 * For bidirectional RPC (server calling back to client), use
 * newWorkersWebSocketRpcSession instead.
 *
 * @param request - The HTTP request with Upgrade header
 * @param handler - Optional server RPC handler
 * @param options - RPC handler options
 * @returns A 101 Response with the client WebSocket, or 400 for non-upgrade
 */
export function newWorkersWebSocketRpcResponse(
  request: Request,
  handler?: RpcHandler,
  options?: RpcHandlerOptions,
): Response {
  return newWorkersWebSocketRpcSession(request, handler, options).response;
}

/**
 * Handle a WebSocket upgrade request in Cloudflare Workers, returning a
 * discriminated union with either `{ ok: true, response, session }` for an
 * upgraded connection or `{ ok: false, response }` (400) for non-upgrade requests.
 *
 * Use `session.call("name", params)` or `session.notify("name", params)` to invoke
 * remote contract entries. Pass a `(session) => createRpcHandler(...)` factory when
 * local handlers need to call back into the peer without a TDZ variable.
 */
export function newWorkersWebSocketRpcSession<
  TRemote extends RpcContract<TRemote> = Record<never, never>,
>(
  request: Request,
  handler?: RpcHandlerInput<TRemote>,
  options?: RpcWebSocketOptions<TRemote>,
): WorkersWebSocketRpcResult<TRemote> {
  if (request.headers.get("Upgrade") !== "websocket") {
    return {
      ok: false,
      response: new Response("Expected WebSocket upgrade", {
        status: 400,
      }),
    };
  }

  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();

  // Complete the WebSocket close handshake when the client disconnects.
  // Without this workerd detects a hung connection that will never
  // generate a response (error 1101).
  // https://developers.cloudflare.com/workers/observability/errors/
  server.addEventListener("close", () => {
    server.close();
  });

  const transport = createWebSocketTransport(server);
  const session = new RpcSession<TRemote>(transport, handler, {
    ...options,
    role: "acceptor",
  });

  const response = new Response(null, { status: 101, webSocket: client });
  return { ok: true, response, session };
}

/**
 * Create a WebSocket RPC client session.
 * Accepts a WebSocket URL (string) or an existing WebSocket instance.
 *
 * @param ws - Either a URL string to connect to, or an existing WebSocket instance
 * @param handler - Optional handler (or factory) for server-to-client calls (bidirectional)
 * @param options - RPC session options (excluding role)
 * @returns An RPC session with call, notify, onClose, close, and Symbol.dispose
 */
export function newWebSocketRpcSession<TRemote extends RpcContract<TRemote> = Record<never, never>>(
  ws: WebSocket | string,
  handler?: RpcHandlerInput<TRemote>,
  options?: RpcWebSocketOptions<TRemote>,
): RpcSession<TRemote> {
  const socket = typeof ws === "string" ? new WebSocket(ws) : ws;
  const transport = createWebSocketTransport(socket);

  return new RpcSession<TRemote>(transport, handler, {
    ...options,
    role: "initiator",
  });
}
