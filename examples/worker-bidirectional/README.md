# worker-bidirectional

Bidirectional WebSocket RPC with a Durable Object audit log.

This demo has the server pushing notifications to the client. Each call on the
server publishes an event through a Durable Object so every connected tab sees
it.

Open the page in two browser tabs and watch events from one tab appear in the
other.

## Setting up a bidirectional WebSocket RPC session

Use `newWorkersWebSocketRpcSession` to handle upgrades and get a typed
`RpcSession`. Narrow on `upgrade.ok`, then use `upgrade.session.notify` to push
events to the client and `upgrade.session.onClose()` to clean up on disconnect.

```ts
const upgrade = newWorkersWebSocketRpcSession<ClientApi>(request, handler);
if (!upgrade.ok) return upgrade.response;

// Push notifications to the client
upgrade.session.notify("onEvent", event);

// Clean up when the WebSocket disconnects
upgrade.session.onClose(() => {
  /* ... */
});

return upgrade.response;
```

## Running

```bash
# from repo root
npm run build

cd examples/worker-bidirectional
npm install
cd web && npm install && npm run build && cd ..

npm run dev
```

Open http://localhost:8787.

## Structure

```
src/worker.ts          Worker + AuditLog Durable Object
web/src/app.ts         Client - bidirectional RPC with onEvent notification handler
web/src/style.css      Styles (two-column layout)
web/index.html         Vite entry point
web/vite.config.ts     Aliases @jmorrell/jsonrpc to the local dist build
```

## What it demonstrates

- **Bidirectional RPC**. The server sends `onEvent` notifications to every
  connected client.
- **`newWorkersWebSocketRpcSession`**. Returns `{ ok: true, response, session }`
  on upgrade or `{ ok: false, response }` with status `400` otherwise.
- **`newWebSocketRpcSession` with local handler**. Registers a client-side
  `createRpcHandler<ClientApi>` for incoming server notifications.
- **Durable Object**. A singleton DO manages all WebSocket sessions and
  broadcasts events so every connected tab sees every call.
