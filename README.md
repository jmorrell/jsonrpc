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

### Define a TypeScript interface

This serves as the service contract. Import it on both client and server for end-to-end type safety.

```ts
export interface HelloService {
  methods: {
    hello(params: { name: string }): Promise<string>;
    ping(): Promise<{ ok: true }>;
  };
  notifications?: {
    logEvent(params: { message: string }): void;
  };
}
```

Params may be an object or an array (or omitted).

### Client (HTTP)

```ts
import { newHttpBatchRpcSession } from "@jmorrell/jsonrpc";
import type { HelloService } from "./contract";

const client = newHttpBatchRpcSession<HelloService>("https://example.com/api");

const greeting = await client.call("hello", { name: "World" });
const pong = await client.call("ping");
client.notify("logEvent", { message: "greeted" });
```

TypeScript validates method names, parameter types, and return types. You get full autocompletion and errors.

### Server (Cloudflare Workers)

```ts
import { createRpcHandler, newWorkersRpcResponse } from "@jmorrell/jsonrpc";
import type { HelloService } from "./contract";

const handler = createRpcHandler<HelloService>({
  methods: {
    hello: async ({ name }) => `Hello, ${name}!`,
    ping: async () => ({ ok: true }),
  },
  notifications: {
    logEvent: ({ message }) => console.log(message),
  },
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

## JSON-RPC spec support

This library implements the [JSON-RPC 2.0 Specification](https://www.jsonrpc.org/specification).

## HTTP client API

### Auto-batching

Calls and notifications made in the same event loop turn batch into one HTTP request via `setTimeout(0)`:

```ts
const [a, b] = await Promise.all([
  client.call("hello", { name: "Ada" }),
  client.call("hello", { name: "Grace" }),
]);
```

### Custom headers

```ts
const client = newHttpBatchRpcSession<HelloService>({
  url: "https://example.com/api",
  getHeaders: () => ({ Authorization: `Bearer ${token}` }),
});
```

`getHeaders` can be async. You can also pass a custom `transport` function instead of `url`.

## WebSocket RPC

HTTP clients and WebSocket sessions share `RpcCaller` with `call` and `notify`. Each WebSocket call sends one JSON-RPC message over the connection.

### Client

Pass a URL string or an existing `WebSocket`. Pass an optional local handler for server-to-client calls:

```ts
import { createRpcHandler, newWebSocketRpcSession } from "@jmorrell/jsonrpc";
import type { ClientContract, ServerContract } from "./contract";

const localHandler = createRpcHandler<ClientContract>({
  notifications: {
    onEvent: (event) => console.log(event),
  },
});

using session = newWebSocketRpcSession<ServerContract>("wss://example.com/api", localHandler);
const result = await session.call("hello", { name: "World" });
```

### Server (Cloudflare Workers)

`newWorkersWebSocketRpcSession` returns `{ ok: true, response, session }` on an upgrade request, or `{ ok: false, response }` with status `400` otherwise:

```ts
import { createRpcHandler, newWorkersWebSocketRpcSession } from "@jmorrell/jsonrpc";
import type { ClientContract, ServerContract } from "./contract";

const serverHandler = createRpcHandler<ServerContract>({
  methods: {
    hello: async ({ name }) => `Hello, ${name}!`,
  },
});

export default {
  fetch(request: Request) {
    const upgrade = newWorkersWebSocketRpcSession<ClientContract>(request, serverHandler);
    if (!upgrade.ok) return upgrade.response;

    upgrade.session.notify("onEvent", { message: "hello" });
    upgrade.session.onClose(() => console.log("Client disconnected"));
    return upgrade.response;
  },
};
```

Pass a factory function when a local handler calls back into the peer:

```ts
export default {
  fetch(request: Request) {
    const upgrade = newWorkersWebSocketRpcSession<ClientContract>(request, (session) =>
      createRpcHandler<ServerContract>({
        methods: {
          compute: async ({ n }) => n * (await session.call("getMultiplier")),
        },
      }),
    );
    if (!upgrade.ok) return upgrade.response;
    return upgrade.response;
  },
};
```

### Session lifecycle

```ts
session.onClose(() => console.log("Connection closed"));
session.close();
```

`RpcSession` implements `Symbol.dispose` for `using` declarations. Calling a method after close rejects with `"Session is closed"`.

## Server API

- `createRpcHandler<Contract>(handlers)`. Builds an `RpcHandler` from `methods` and `notifications` maps.
- `newWorkersRpcResponse(request, handler, options?)`. Routes `POST` to HTTP batch with `Access-Control-Allow-Origin: *`, `Upgrade: websocket` to WebSocket RPC, and everything else to `400`.
- `newHttpBatchRpcResponse(request, handler, options?)`. Returns `405` with `Allow: POST` for non-POST requests, `-32700` for invalid JSON, `204` for notification-only bodies, and `200` JSON otherwise.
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

When a remote method returns a JSON-RPC error, the client throws an `RpcError` with `message`, `code`, and optional `data`:

```ts
import { RpcError } from "@jmorrell/jsonrpc";

try {
  await client.call("divide", { a: 1, b: 0 });
} catch (err) {
  if (err instanceof RpcError) {
    console.log(err.message);
    console.log(err.code);
  }
}
```

Internal errors follow the [spec-defined error codes](https://www.jsonrpc.org/specification#error_object):

| Code   | Meaning          |
| ------ | ---------------- |
| -32700 | Parse error      |
| -32600 | Invalid request  |
| -32601 | Method not found |
| -32602 | Invalid params   |
| -32603 | Internal error   |

### Selecting public handler errors

By default, thrown values serialize using their `message`, numeric `code` or `-32000`, and optional `data`. Provide a synchronous `serializeError(error, method)` callback to control which details reach callers:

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

`onError` still receives `HANDLER_ERROR` with the original thrown value as its `cause` before serialization. Callbacks must not throw. Returning an error does not undo the handler's effects or make retrying safe. The application selects safe messages and data, including those on `RpcError`.

### HTTP response failures

For non-2xx HTTP responses, the fetch client throws `RpcError` with the HTTP status as its `code`. An `application/json` response with a nonempty string `error` field supplies the message. Otherwise the message is `Request failed (HTTP <status>).`. Every call in a rejected HTTP batch receives the same error. These HTTP failures do not establish whether the server executed the request.

### `RpcProtocolError`

Protocol diagnostics are reported via `onError` as `RpcProtocolError` instances with `code` and optional `method`:

| Code                  | Meaning                                         |
| --------------------- | ----------------------------------------------- |
| `PARSE_ERROR`         | Malformed JSON on transport                     |
| `INVALID_MESSAGE`     | Non-object message received                     |
| `UNROUTABLE_MESSAGE`  | Message is neither request nor response         |
| `INVALID_RESPONSE`    | Response fails structural validation            |
| `INVALID_PARAMS`      | Notification params rejected by `paramsMode`    |
| `METHOD_MISMATCH`     | Notification sent for a request/response method |
| `NULL_RESPONSE_ID`    | Response has null or undefined ID               |
| `UNKNOWN_RESPONSE_ID` | No pending call for response ID                 |
| `HANDLER_ERROR`       | Service method or middleware threw              |
| `SEND_FAILED`         | Transport send threw                            |

## License

MIT
