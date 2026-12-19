# @jmorrell/jsonrpc

Lightweight [JSON-RPC 2.0](https://www.jsonrpc.org/specification) library for TypeScript built around explicit typed descriptors — no `Proxy` traps.

- Compile-time distinction between request/response `Method` and fire-and-forget `Notification`
- Exhaustive flat-object server handler registration (`createRpcHandler`)
- Spec-compliant JSON-RPC 2.0 (batches, named/positional params, notifications)
- Bidirectional communication over WebSocket or custom transports
- Optional zero-dependency parameter/result decoders (`decodeParams`, `decodeResult`)
- Transport-agnostic core, zero runtime dependencies
- Designed for Cloudflare Workers

## Installation

```
npm i @jmorrell/jsonrpc
```

## Basic usage

### Define standalone descriptors

Share these descriptors between client and server for end-to-end type safety:

```ts
import { method, notification } from "@jmorrell/jsonrpc";

export const hello = method<{ name: string }, string>("hello");
export const logEvent = notification<{ message: string }>("logEvent");

export const api = { hello, logEvent };
```

You literally cannot `call()` a `Notification` or `notify()` a `Method` — the compiler rejects both. Descriptor params are constrained to `object | void` per JSON-RPC 2.0 §4.2 (object or array params, or omitted).

### Server (Cloudflare Workers)

Register handlers with a flat object via `createRpcHandler`. Missing or unknown keys are compile-time errors:

```ts
import { createRpcHandler, newWorkersRpcResponse } from "@jmorrell/jsonrpc";
import { api } from "./contract";

const handler = createRpcHandler(api, {
  hello: ({ name }) => `Hello, ${name}!`,
  logEvent: ({ message }) => console.log(message),
});

export default {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === "/api") {
      return newWorkersRpcResponse(request, handler);
    }
    return new Response("Not found", { status: 404 });
  },
};
```

### Client (HTTP with auto-batching)

```ts
import { newHttpBatchRpcSession } from "@jmorrell/jsonrpc";
import { api, hello, logEvent } from "./contract";

// Optional contract type parameter locks calls/notifications to `api`:
const client = newHttpBatchRpcSession<typeof api>("https://example.com/api");

const result = await client.call(hello, { name: "World" });
client.notify(logEvent, { message: "greeted" });
```

Calls and notifications made in the same event loop turn are batched into a single HTTP POST request via `setTimeout(0)`:

```ts
// One HTTP request containing a JSON-RPC batch array:
const [sum, product] = await Promise.all([
  client.call(add, { a: 1, b: 2 }),
  client.call(multiply, { a: 2, b: 4 }),
]);
```

Custom headers:

```ts
const client = newHttpBatchRpcSession<typeof api>({
  url: "https://example.com/api",
  getHeaders: () => ({ Authorization: `Bearer ${token}` }),
});
```

## Optional decoders (zero dependencies)

Attach optional `decodeParams` / `decodeResult` functions to any descriptor:

```ts
export const getItem = method<{ id: string }, { id: string; title: string }>("getItem", {
  decodeParams: (input) => {
    if (
      typeof input === "object" &&
      input !== null &&
      !Array.isArray(input) &&
      typeof input.id === "string"
    ) {
      return { ok: true, value: { id: input.id } };
    }
    return { ok: false, message: "'id' must be a string" };
  },
});
```

- Invalid `decodeParams` on a request returns `-32602` (or custom `code`/`data`) without firing `HANDLER_ERROR` or invoking the handler.
- Invalid `decodeParams` on a notification drops it, reports `INVALID_PARAMS` via `onError`, and returns no response.
- Invalid `decodeResult` on a client rejects the call with `RpcProtocolError("INVALID_RESPONSE", ...)` (and reports it via `onError` on `RpcSession`).

## WebSocket RPC

Both HTTP batch clients and WebSocket sessions expose the same `call(descriptor, params)` and `notify(descriptor, params)` interface.

### Client

```ts
import { createRpcHandler, newWebSocketRpcSession } from "@jmorrell/jsonrpc";
import { clientApi, hello, serverApi } from "./contract";

const localHandler = createRpcHandler(clientApi, {
  onEvent: (event) => console.log("Server pushed:", event),
});

using session = newWebSocketRpcSession<typeof serverApi>("wss://example.com/api", localHandler);
const result = await session.call(hello, { name: "World" });
```

### Server (Cloudflare Workers)

`newWorkersWebSocketRpcSession` returns a discriminated union so non-upgrade requests are handled cleanly instead of returning a fake closed session:

```ts
import { newWorkersWebSocketRpcSession } from "@jmorrell/jsonrpc";
import { clientApi, onEvent } from "./contract";

export default {
  async fetch(request: Request) {
    const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(request, serverHandler);
    if (!upgrade.ok) return upgrade.response; // 400 Expected WebSocket upgrade

    upgrade.session.notify(onEvent, { message: "hello" });
    upgrade.session.onClose(() => console.log("Client disconnected"));
    return upgrade.response;
  },
};
```

When local handlers need to call back into the peer, pass a factory `(session) => createRpcHandler(...)` to avoid a temporary-dead-zone variable:

```ts
const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(request, (session) =>
  createRpcHandler(serverApi, {
    compute: async ({ n }) => n * (await session.call(getMultiplier)),
  }),
);
if (!upgrade.ok) return upgrade.response;
return upgrade.response;
```

## Server API

- `newWorkersRpcResponse(request, handler, options?)` — routes `POST` to HTTP batch (with permissive CORS), `Upgrade: websocket` to WebSocket RPC, else `400`.
- `newHttpBatchRpcResponse(request, handler, options?)` — HTTP handler (`405` on non-POST, `-32700` on invalid JSON, `204` on notification-only requests, `200` JSON otherwise).
- `newWorkersWebSocketRpcResponse(request, handler?, options?)` — WebSocket upgrade handler returning just the `Response`.
- `newWorkersWebSocketRpcSession(request, handler?, options?)` — returns `{ ok: true, response, session } | { ok: false, response }`.
- `processRpc(body, handler, options?)` / `processSingleRequest(body, handler, options?)` — transport-agnostic core processor.

### Handler options

- `onError?: (err: RpcProtocolError) => void` — receives protocol diagnostics (`PARSE_ERROR`, `INVALID_MESSAGE`, `UNROUTABLE_MESSAGE`, `INVALID_RESPONSE`, `INVALID_PARAMS`, `METHOD_MISMATCH`, `NULL_RESPONSE_ID`, `UNKNOWN_RESPONSE_ID`, `HANDLER_ERROR`, `SEND_FAILED`).
- `serializeError?: (error: unknown, method: string) => { code: number; message: string; data?: unknown }` — synchronously maps thrown handler errors to public JSON-RPC error objects.
- `middleware?: <T>(context: RpcHandlerContext, next: () => Promise<T>) => Promise<T>` — wraps single requests (`{ kind: "request", method }`, including 1-item batches) and multi-item batches (`{ kind: "batch", methods }`).
- `paramsMode?: "any" | "named-only"` — defaults to `"any"`; `"named-only"` rejects array params with `-32602` on requests (or `INVALID_PARAMS` on notifications).

## Error handling

Remote JSON-RPC errors reject with `RpcError` (`message`, `code`, optional `data`). Non-2xx HTTP responses also reject with `RpcError` using the HTTP status code and an `application/json` `{ error: "..." }` message when present.

Protocol-level issues are reported as `RpcProtocolError` instances carrying `code` and optional `method`.

## License

MIT
