# @jmorrell/jsonrpc

TypeScript [JSON-RPC 2.0](https://www.jsonrpc.org/specification) library with zero runtime dependencies. Works over HTTP, WebSocket, and custom transports, including Cloudflare Workers.

## Installation

```sh
npm i @jmorrell/jsonrpc
```

## Define descriptors

Share method and notification descriptors between client and server:

```ts
import { method, notification } from "@jmorrell/jsonrpc";

export const hello = method<{ name: string }, string>("hello");
export const logEvent = notification<{ message: string }>("logEvent");

export const api = { hello, logEvent };
```

`method<Req, Res>(name, codecs?)` defines a request/response method. `notification<Params>(name, codecs?)` defines a notification with no response. Params must be an object, an array, or `void`.

## Server

Register handlers for a contract with `createRpcHandler`:

```ts
import { createRpcHandler, newWorkersRpcResponse } from "@jmorrell/jsonrpc";
import { api } from "./contract";

const handler = createRpcHandler(api, {
  hello: ({ name }) => `Hello, ${name}!`,
  logEvent: ({ message }) => console.log(message),
});

export default {
  fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === "/api") {
      return newWorkersRpcResponse(request, handler);
    }
    return new Response("Not found", { status: 404 });
  },
};
```

## HTTP batch client

```ts
import { newHttpBatchRpcSession } from "@jmorrell/jsonrpc";
import { api, hello, logEvent } from "./contract";

const client = newHttpBatchRpcSession<typeof api>("https://example.com/api");

const result = await client.call(hello, { name: "World" });
client.notify(logEvent, { message: "greeted" });
```

The `typeof api` type parameter restricts `call` and `notify` to descriptors in `api`.

Calls and notifications made in the same event loop turn are sent in one JSON-RPC batch request:

```ts
const [a, b] = await Promise.all([
  client.call(hello, { name: "Ada" }),
  client.call(hello, { name: "Grace" }),
]);
```

Pass an options object to attach request headers:

```ts
const client = newHttpBatchRpcSession<typeof api>({
  url: "https://example.com/api",
  getHeaders: () => ({ Authorization: `Bearer ${token}` }),
});
```

## Decoders

Descriptors accept optional `decodeParams` and `decodeResult` functions:

```ts
import { method } from "@jmorrell/jsonrpc";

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

- Failed `decodeParams` on a request returns `-32602` (or the decoder's `code` and `data`) without calling the handler or `onError`.
- Failed `decodeParams` on a notification drops the notification and reports `INVALID_PARAMS` to `onError`.
- Failed `decodeResult` on a client rejects the call with `RpcProtocolError("INVALID_RESPONSE", ...)`.

## WebSocket

HTTP clients and WebSocket sessions share the same `call` and `notify` methods.

### Client

```ts
import { createRpcHandler, newWebSocketRpcSession } from "@jmorrell/jsonrpc";
import { clientApi, hello, serverApi } from "./contract";

const localHandler = createRpcHandler(clientApi, {
  onEvent: (event) => console.log(event),
});

using session = newWebSocketRpcSession<typeof serverApi>("wss://example.com/api", localHandler);
const result = await session.call(hello, { name: "World" });
```

### Server (Cloudflare Workers)

`newWorkersWebSocketRpcSession` returns `{ ok: true, response, session }` on an upgrade request and `{ ok: false, response }` (status `400`) otherwise:

```ts
import { newWorkersWebSocketRpcSession } from "@jmorrell/jsonrpc";
import { clientApi, onEvent } from "./contract";

export default {
  fetch(request: Request) {
    const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(request, serverHandler);
    if (!upgrade.ok) return upgrade.response;

    upgrade.session.notify(onEvent, { message: "hello" });
    upgrade.session.onClose(() => console.log("closed"));
    return upgrade.response;
  },
};
```

To call back into the peer from a local handler, pass a factory function:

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

- `newWorkersRpcResponse(request, handler, options?)`: routes `POST` to HTTP batch with `Access-Control-Allow-Origin: *`, `Upgrade: websocket` to WebSocket RPC, and everything else to `400`.
- `newHttpBatchRpcResponse(request, handler, options?)`: HTTP handler. Returns `405` for non-POST, `-32700` for invalid JSON, `204` for notification-only bodies, and `200` JSON otherwise.
- `newWorkersWebSocketRpcResponse(request, handler?, options?)`: WebSocket upgrade handler that returns `Response`.
- `newWorkersWebSocketRpcSession(request, handler?, options?)`: returns `{ ok: true, response, session } | { ok: false, response }`.
- `processRpc(body, handler, options?)` and `processSingleRequest(body, handler, options?)`: transport-agnostic request processors.

### Handler options

- `onError?: (err: RpcProtocolError) => void`: receives protocol diagnostics.
- `serializeError?: (error: unknown, method: string) => { code: number; message: string; data?: unknown }`: maps thrown handler errors to JSON-RPC error objects. Must return synchronously.
- `middleware?: <T>(context: RpcHandlerContext, next: () => Promise<T>) => Promise<T>`: wraps single requests (`{ kind: "request", method }`, including 1-item batches) and multi-item batches (`{ kind: "batch", methods }`).
- `paramsMode?: "any" | "named-only"`: defaults to `"any"`. `"named-only"` rejects array params with `-32602` on requests and reports `INVALID_PARAMS` on notifications.

## Errors

Remote JSON-RPC errors reject with `RpcError`, which has `message`, `code`, and optional `data`. Non-2xx HTTP responses also reject with `RpcError` using the HTTP status as `code`, and the `error` string from an `application/json` body when present.

Protocol diagnostics use `RpcProtocolError` with `code` and optional `method`:

- `PARSE_ERROR`
- `INVALID_MESSAGE`
- `UNROUTABLE_MESSAGE`
- `INVALID_RESPONSE`
- `INVALID_PARAMS`
- `METHOD_MISMATCH`
- `NULL_RESPONSE_ID`
- `UNKNOWN_RESPONSE_ID`
- `HANDLER_ERROR`
- `SEND_FAILED`

## License

MIT
