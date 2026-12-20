# @jmorrell/jsonrpc

Lightweight [JSON-RPC 2.0](https://www.jsonrpc.org/specification) library for TypeScript.

- Spec-compliant JSON-RPC 2.0
- Supports batched requests
- Supports bidirectional communication
- Works great with TypeScript
- Transport-agnostic core
- Zero dependencies
- Designed for Cloudflare Workers

## Installation

```
npm i @jmorrell/jsonrpc
```

## Influences

This library was influenced by the designs of:

- [typed-rpc](https://github.com/fgnass/typed-rpc)
- [capnweb](https://github.com/cloudflare/capnweb)

## Comparison with Cap'n Web

Cap'n Web is an object-capabilities RPC library from [Kenton Varda](https://github.com/kentonv). Beyond its
support for object-capabilities, it is designed to integrate very nicely with TypeScript and Cloudflare Workers.
I couldn't find a JSON-RPC library that worked as nicely, so I ~~stole its design~~ used Cap'n Web as inspiration
for a JSON-RPC implementation.

Cap'n Web has a number of benefits over JSON-RPC

- **Object capabilities**. You can pass functions and classes by reference. This is more than a feature, it completely changes how expressive your API can be, and enables patterns that are not possible with a more limited RPC protocol.
- **Pipelining**. Invoke two methods and then pass their results into a third in one round-trip.
- **Support for non-JSON data types**: `ReadableStream`, `bigint`, `Date`

So why would you ever want to use JSON-RPC instead?

Mainly [**it's boring**](https://mcfunley.com/choose-boring-technology) and has been around for longer than a few months. The [JSON-RPC 2.0 Spec](https://www.jsonrpc.org/specification) was last updated in 2013. Even more impressive, you can sit down with a cup of coffee and read the whole thing. Your coffee might not even be cool enough to drink when you've finished.

A few more points:

- Widely used in the [Language Server Protocol](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) which drives code-editing basically everywhere
- Used in [MCP spec](https://modelcontextprotocol.io/specification/2025-11-25)
- Easy to invoke with plain `curl` commands
- Works well with browser dev tools
- Many client implementations in many languages

Cap'n Web is strictly more powerful, and I look forward to seeing it grow and mature, but for many projects today JSON-RPC is a great fit.

## Basic usage

### Define descriptors

Share method and notification descriptors between client and server:

```ts
import { method, notification } from "@jmorrell/jsonrpc";

export const hello = method<{ name: string }, string>("hello");
export const logEvent = notification<{ message: string }>("logEvent");

export const api = { hello, logEvent };
```

`method<Req, Res>(name, codecs?)` defines a request/response method. `notification<Params>(name, codecs?)` defines a notification with no response. Params must be an object, an array, or `void`.

### Client (HTTP)

```ts
import { newHttpBatchRpcSession } from "@jmorrell/jsonrpc";
import { api, hello, logEvent } from "./contract";

const client = newHttpBatchRpcSession<typeof api>("https://example.com/api");

const result = await client.call(hello, { name: "World" });
client.notify(logEvent, { message: "greeted" });
```

The `typeof api` type parameter restricts `call` and `notify` to descriptors in `api`.

### Server (Cloudflare Workers)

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

## HTTP client API

### Auto-batching

Calls and notifications made in the same event loop turn are batched into one HTTP request via `setTimeout(0)`:

```ts
const [a, b] = await Promise.all([
  client.call(hello, { name: "Ada" }),
  client.call(hello, { name: "Grace" }),
]);
```

### Custom headers

Pass an options object with a sync or async `getHeaders` function, or pass a custom `transport`:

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

- When `decodeParams` returns `{ ok: false }` on a request, the server returns `-32602`, or the decoder's `code` and `data`, without calling the handler or `onError`.
- When `decodeParams` returns `{ ok: false }` on a notification, the server drops it and reports `INVALID_PARAMS` to `onError`.
- When `decodeResult` returns `{ ok: false }` on a client, the call rejects with an `INVALID_RESPONSE` `RpcProtocolError`. On `RpcSession`, it also reports the error to `onError`.

## WebSocket RPC

HTTP clients and WebSocket sessions share the same `call` and `notify` methods. Each WebSocket call sends an individual JSON-RPC message over the connection.

### Client

Pass a URL string or an existing `WebSocket`, and an optional local handler for server-to-client calls:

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

`newWorkersWebSocketRpcSession` returns `{ ok: true, response, session }` on an upgrade request, or `{ ok: false, response }` with status `400` otherwise:

```ts
import { newWorkersWebSocketRpcSession } from "@jmorrell/jsonrpc";
import { clientApi, onEvent } from "./contract";

export default {
  fetch(request: Request) {
    const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(request, serverHandler);
    if (!upgrade.ok) return upgrade.response;

    upgrade.session.notify(onEvent, { message: "hello" });
    upgrade.session.onClose(() => console.log("Client disconnected"));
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

### Session lifecycle

```ts
session.onClose(() => console.log("Connection closed"));
session.close();
```

`RpcSession` implements `Symbol.dispose` for `using` declarations. Calling a method after close rejects with `"Session is closed"`.

## Server API

- `newWorkersRpcResponse(request, handler, options?)`. Routes `POST` to HTTP batch with `Access-Control-Allow-Origin: *`, `Upgrade: websocket` to WebSocket RPC, and everything else to `400`.
- `newHttpBatchRpcResponse(request, handler, options?)`. Returns `405` with `Allow: POST` for non-POST, `-32700` for invalid JSON, `204` for notification-only bodies, and `200` JSON otherwise.
- `newWorkersWebSocketRpcResponse(request, handler?, options?)`. Handles a Cloudflare Workers WebSocket upgrade and returns a `Response`.
- `newWorkersWebSocketRpcSession(request, handler?, options?)`. Returns `{ ok: true, response, session } | { ok: false, response }`.
- `processRpc(body, handler, options?)` and `processSingleRequest(body, handler, options?)`. Take a parsed JSON body and return response objects, or `null` for notifications.

### Handler options

Server handlers and `RpcSession` accept `RpcHandlerOptions`:

- `onError?: (err: RpcProtocolError) => void`. Receives protocol diagnostics.
- `serializeError?: (error: unknown, method: string) => { code: number; message: string; data?: unknown }`. Synchronously maps thrown handler errors to JSON-RPC error objects.
- `middleware?: <T>(context: RpcHandlerContext, next: () => Promise<T>) => Promise<T>`. Wraps single requests with `{ kind: "request", method }`, including 1-item batches, and multi-item batches with `{ kind: "batch", methods }`.
- `paramsMode?: "any" | "named-only"`. Defaults to `"any"`. `"named-only"` rejects array params with `-32602` on requests and reports `INVALID_PARAMS` on notifications.

## Error handling

### `RpcError`

Remote JSON-RPC errors reject with `RpcError`. Each error has `message`, `code`, and optional `data`:

```ts
import { RpcError } from "@jmorrell/jsonrpc";

try {
  await client.call(divide, { a: 1, b: 0 });
} catch (err) {
  if (err instanceof RpcError) {
    console.log(err.message);
    console.log(err.code);
  }
}
```

Standard JSON-RPC error codes: `-32700` (Parse error), `-32600` (Invalid Request), `-32601` (Method not found), `-32602` (Invalid params), `-32603` (Internal error).

For non-2xx HTTP responses, the fetch client rejects with `RpcError` using the HTTP status as `code`. If the response is `application/json` with a nonempty string `error` field, that string becomes `message`. Otherwise `message` is `Request failed (HTTP <status>).`. Every call in a rejected HTTP batch receives the same error.

### Selecting public handler errors

By default, thrown values are serialized using their `message`, numeric `code` or `-32000`, and optional `data`. Provide a synchronous `serializeError(error, method)` callback to control what reaches callers:

```ts
import { newWorkersRpcResponse, RpcError } from "@jmorrell/jsonrpc";

return newWorkersRpcResponse(request, handler, {
  serializeError(error, method) {
    if (error instanceof RpcError) {
      return { code: error.code, message: error.message, data: error.data };
    }
    return {
      code: -32603,
      message: "Internal error",
    };
  },
});
```

`onError` still receives `HANDLER_ERROR` with the original thrown value as its `cause` before serialization.

### `RpcProtocolError`

Protocol diagnostics are reported to `onError` as `RpcProtocolError` instances with `code` and optional `method`:

| Code                  | Meaning                                         |
| --------------------- | ----------------------------------------------- |
| `PARSE_ERROR`         | Malformed JSON on transport                     |
| `INVALID_MESSAGE`     | Non-object message received                     |
| `UNROUTABLE_MESSAGE`  | Message is neither request nor response         |
| `INVALID_RESPONSE`    | Response fails structural or decoder validation |
| `INVALID_PARAMS`      | Notification params failed validation           |
| `METHOD_MISMATCH`     | Notification sent for a request/response method |
| `NULL_RESPONSE_ID`    | Response has null or undefined ID               |
| `UNKNOWN_RESPONSE_ID` | No pending call for response ID                 |
| `HANDLER_ERROR`       | Handler threw                                   |
| `SEND_FAILED`         | Transport send threw                            |

## License

MIT
