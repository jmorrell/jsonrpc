# worker-basic

Interactive playground for `@jmorrell/jsonrpc` on Cloudflare Workers.

Defines a handful of toy RPC methods on the server and serves a static page
where you can invoke them individually or in bulk. A toggle switches between
HTTP batch and WebSocket transports. The server code is identical because
`newWorkersRpcResponse` routes both automatically.

## Running

```bash
# from repo root - the example links to the local library build
npm run build

# install and build the example
cd examples/worker-basic
npm install
cd web && npm install && npm run build && cd ..

# start the dev server
npm run dev
```

Open http://localhost:8787.

## Structure

```
src/worker.ts          Cloudflare Worker - defines Api and routes /api
web/src/app.ts         Client - uses newHttpBatchRpcSession or newWebSocketRpcSession
web/src/style.css      Styles
web/index.html         Vite entry point
web/vite.config.ts     Aliases @jmorrell/jsonrpc to the local dist build
```

## What it demonstrates

- **Defining a service**. Pure TypeScript contract (`Api`) paired with
  `createRpcHandler<Api>` and passed to `newWorkersRpcResponse`.
- **HTTP auto-batching**. Calls made in the same tick combine into a single
  POST containing a JSON-RPC batch array.
- **WebSocket transport**. Persistent connection where each call is an
  individual JSON-RPC message.
- **Type-safe client**. `newHttpBatchRpcSession<Api>` and
  `newWebSocketRpcSession<Api>` share the same `call` and `notify` API.
- **Raw protocol visibility**. Every call shows the JSON-RPC request and
  response side by side.
