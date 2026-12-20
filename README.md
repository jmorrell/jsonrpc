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

### Define a contract

Define a TypeScript interface with `methods`, `notifications`, or both. Contracts have no runtime code.

```ts
export interface MyContract {
  methods: {
    hello(params: { name: string }): string;
    ping(): { ok: true };
  };
  notifications?: {
    logEvent(params: { message: string }): void;
  };
}
```

Method return types may be sync values or `Promise<T>`, and client calls unwrap them with `Awaited`. Per JSON-RPC 2.0 §4.2, each method or notification takes either no parameters or one structured parameter, such as a plain object for named params (`{ name: string }`) or a tuple or array for positional params (`[number, number]`). Positional arrays pass directly to the handler as a single argument (`add: ([a, b]) => a + b`), not spread. Existing TypeScript interfaces that follow this shape can be plugged directly into `methods` or `notifications`.

### Client (HTTP)

```ts
import { newHttpBatchRpcSession } from "@jmorrell/jsonrpc";
import type { MyContract } from "./contract";

const client = newHttpBatchRpcSession<MyContract>("https://example.com/api");

const greeting = await client.call("hello", { name: "World" });
const pong = await client.call("ping");
client.notify("logEvent", { message: "greeted" });
```

TypeScript checks method names, parameter types, return types, and the split between `call` and `notify`. Calling a notification, notifying a method, or passing an unknown name fails at compile time.

### Server (Cloudflare Workers)

Register handlers with `createRpcHandler<Contract>`:

```ts
import { createRpcHandler, newWorkersRpcResponse } from "@jmorrell/jsonrpc";
import type { MyContract } from "./contract";

const handler = createRpcHandler<MyContract>({
  methods: {
    hello: ({ name }) => `Hello, ${name}!`,
    ping: () => ({ ok: true }),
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

Pass inline plain object literals to `createRpcHandler` so TypeScript checks that every contract entry has a handler and rejects extra keys at compile time. Because contracts are pure types with no runtime schema, `createRpcHandler` registers every own function on the `methods` and `notifications` objects at runtime and rejects class instances. At runtime the server enforces the split between methods and notifications and returns `-32601` for unknown names.

## JSON-RPC spec support

This library implements the [JSON-RPC 2.0 Specification](https://www.jsonrpc.org/specification):

- **Named and positional parameters.** Object params (`{ name: "World" }`) and array params (`[1, 2]`) pass directly as the handler's single parameter, and omitted params invoke the handler with no arguments. Set `paramsMode: "named-only"` to reject array params with `-32602`.
- **Notifications.** Requests without an `id` execute matching notification handlers and produce no response. `processRpc` returns `null`, HTTP returns `204 No Content`, and WebSocket sends nothing. Sending a notification for a request/response method drops it and reports `METHOD_MISMATCH` to `onError`. Sending a request with an `id` for a notification returns `-32601`.
- **Batches.** Mixed batches of requests and notifications execute concurrently. They return responses only for non-notification items, or `null` and HTTP `204` if every item is a notification.

## HTTP client API

### Auto-batching

Calls and notifications made in the same event loop turn batch into one HTTP request via `setTimeout(0)`:

```ts
const [a, b] = await Promise.all([
  client.call("hello", { name: "Ada" }),
  client.call("hello", { name: "Grace" }),
]);
```

### Custom headers and transports

Pass an options object with a sync or async `getHeaders` function, or pass a custom `transport`:

```ts
const client = newHttpBatchRpcSession<MyContract>({
  url: "https://example.com/api",
  getHeaders: () => ({ Authorization: `Bearer ${token}` }),
});
```

## Decoders

### Server parameter decoders

Pass optional `decoders` to `createRpcHandler` to validate untrusted inputs at runtime. A decoder receives `unknown` and returns `{ ok: true, value }` or `{ ok: false, message, code?, data? }`:

```ts
import { createRpcHandler } from "@jmorrell/jsonrpc";
import type { Decoder } from "@jmorrell/jsonrpc";
import type { MyContract } from "./contract";

const decodeHelloParams: Decoder<{ name: string }> = (input) => {
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    "name" in input &&
    typeof input.name === "string"
  ) {
    return { ok: true, value: { name: input.name } };
  }
  return { ok: false, message: "'name' must be a string" };
};

const handler = createRpcHandler<MyContract>(
  {
    methods: {
      hello: ({ name }) => `Hello, ${name}!`,
      ping: () => ({ ok: true }),
    },
    notifications: {
      logEvent: ({ message }) => console.log(message),
    },
  },
  {
    decoders: {
      hello: decodeHelloParams,
    },
  },
);
```

- When a decoder returns `{ ok: false }` on a request, the server returns `-32602` (or the decoder's `code` and `data`) without calling the handler or `onError`.
- When a decoder returns `{ ok: false }` on a notification, the server drops it and reports `INVALID_PARAMS` to `onError`.
- If a decoder throws, the server reports `HANDLER_ERROR` to `onError` and returns a JSON-RPC error response (or `null` for a notification).

### Client result decoders

HTTP clients, WebSocket sessions, and `RpcSession` accept optional `resultDecoders` keyed by method name:

```ts
const client = newHttpBatchRpcSession<MyContract>({
  url: "https://example.com/api",
  resultDecoders: {
    hello: (input) =>
      typeof input === "string"
        ? { ok: true, value: input }
        : { ok: false, message: "Expected string result" },
  },
});
```

When a result decoder returns `{ ok: false }` or throws, that call rejects with an `INVALID_RESPONSE` `RpcProtocolError` without affecting other calls in the batch. `RpcSession` also reports the error to `onError`.

## WebSocket RPC

HTTP clients and WebSocket sessions share the `RpcCaller` interface (`call` and `notify`). Each WebSocket call sends an individual JSON-RPC message over the connection.

### Client

Pass a URL string or an existing `WebSocket`, and an optional local handler for server-to-client calls:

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
    hello: ({ name }) => `Hello, ${name}!`,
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

Pass a factory function when a local handler needs to call back into the peer:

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

- `createRpcHandler<Contract>(handlers, options?)`. Builds an `RpcHandler` from `methods` and `notifications` maps, with optional `decoders`.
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
  await client.call("divide", { a: 1, b: 0 });
} catch (err) {
  if (err instanceof RpcError) {
    console.log(err.message);
    console.log(err.code);
  }
}
```

Standard JSON-RPC error codes are `-32700` (Parse error), `-32600` (Invalid Request), `-32601` (Method not found), `-32602` (Invalid params), and `-32603` (Internal error).

For non-2xx HTTP responses, the fetch client rejects with `RpcError` using the HTTP status as `code`. If the response is `application/json` with a nonempty string `error` field, that string becomes `message`. Otherwise `message` is `Request failed (HTTP <status>).`. Every call in a rejected HTTP batch receives the same error. These HTTP failures do not establish whether the server executed the request.

### Selecting public handler errors

By default, thrown values serialize using their `message`, numeric `code` or `-32000`, and optional `data`. Provide a synchronous `serializeError(error, method)` callback to control what reaches callers:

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

`onError` still receives `HANDLER_ERROR` with the original thrown value as its `cause` before serialization. Callbacks must not throw. Returning an error does not undo the handler's effects or make retrying safe. The application is responsible for selecting safe messages and data, including those on `RpcError`.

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
| `HANDLER_ERROR`       | Handler, decoder, or middleware threw           |
| `SEND_FAILED`         | Transport send threw                            |

## License

MIT
