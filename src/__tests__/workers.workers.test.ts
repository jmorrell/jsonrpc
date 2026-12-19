import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";
import {
  createRpcHandler,
  method,
  newHttpBatchRpcResponse,
  newHttpBatchRpcSession,
  newWebSocketRpcSession,
  newWorkersRpcResponse,
  newWorkersWebSocketRpcResponse,
  newWorkersWebSocketRpcSession,
  notification,
  processRpc,
  processSingleRequest,
  RpcError,
  RpcProtocolError,
} from "../index.js";

const add = method<[number, number], number>("add");
const log = notification<{ event: string }>("log");
const getMultiplier = method<void, number>("getMultiplier");
const addWithClientMultiplier = method<[number, number], number>("addWithClientMultiplier");
const triggerPush = method<{ msg: string }, string>("triggerPush");
const onEvent = notification<{ msg: string }>("onEvent");
const fail = method<void, never>("fail");

describe("All exports resolve from entry point", () => {
  it("should export all required symbols with correct types", () => {
    expect(typeof method).toBe("function");
    expect(typeof notification).toBe("function");
    expect(typeof createRpcHandler).toBe("function");
    expect(typeof processRpc).toBe("function");
    expect(typeof processSingleRequest).toBe("function");
    expect(typeof newHttpBatchRpcResponse).toBe("function");
    expect(typeof newHttpBatchRpcSession).toBe("function");
    expect(typeof newWorkersWebSocketRpcResponse).toBe("function");
    expect(typeof newWorkersWebSocketRpcSession).toBe("function");
    expect(typeof newWebSocketRpcSession).toBe("function");
    expect(typeof newWorkersRpcResponse).toBe("function");
    expect(typeof RpcError).toBe("function");
    expect(typeof RpcProtocolError).toBe("function");
  });

  it("should instantiate RpcError with message and code", () => {
    const error = new RpcError("test error", -32600);
    expect(error).toBeInstanceOf(RpcError);
    expect(error.message).toBe("test error");
    expect(error.code).toBe(-32600);
  });

  it("should instantiate RpcProtocolError with code, message, and optional method", () => {
    const error = new RpcProtocolError("PARSE_ERROR", "protocol error", { method: "add" });
    expect(error).toBeInstanceOf(RpcProtocolError);
    expect(error.message).toBe("protocol error");
    expect(error.code).toBe("PARSE_ERROR");
    expect(error.method).toBe("add");
  });
});

describe("Workers runtime integration tests", () => {
  describe("HTTP batch functionality in Workers", () => {
    it("should handle single HTTP batch request round-trip", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "add",
          params: [2, 3],
        }),
      });

      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/json");
      expect(await response.json()).toEqual({ jsonrpc: "2.0", id: 1, result: 5 });
    });

    it("should handle batch auto-batching with multiple requests", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify([
          { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
          { jsonrpc: "2.0", id: 2, method: "add", params: [3, 4] },
          { jsonrpc: "2.0", id: 3, method: "greet", params: { name: "World" } },
        ]),
      });

      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data).toEqual([
        { jsonrpc: "2.0", id: 1, result: 3 },
        { jsonrpc: "2.0", id: 2, result: 7 },
        { jsonrpc: "2.0", id: 3, result: "Hello, World!" },
      ]);
    });

    it("should propagate error for unknown method", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "unknownMethod",
          params: [],
        }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ error: { code: -32601 } });
    });

    it("should handle named params over HTTP in Workers", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "echo",
          params: { greeting: "hello", count: 2 },
        }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        jsonrpc: "2.0",
        id: 1,
        result: { greeting: "hello", count: 2 },
      });
    });

    it("should return 204 for notifications over HTTP in Workers", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "log",
          params: { event: "ping" },
        }),
      });

      expect(response.status).toBe(204);
    });

    it("should send HTTP notifications via client.notify against Workers 204 response", async () => {
      const client = newHttpBatchRpcSession({
        transport: async (body: string) => {
          const response = await SELF.fetch("http://localhost/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });
          return response.text();
        },
      });

      // Notification-only batch (204 No Content)
      client.notify(log, { event: "only-notify" });
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Mixed batch (notification + request)
      client.notify(log, { event: "with-request" });
      expect(await client.call(add, [10, 5])).toBe(15);
    });

    it("should include CORS header on POST response", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "add",
          params: [1, 1],
        }),
      });

      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    });

    it("should return 400 for non-POST requests", async () => {
      expect((await SELF.fetch("http://localhost/rpc", { method: "GET" })).status).toBe(400);
      expect((await SELF.fetch("http://localhost/rpc", { method: "DELETE" })).status).toBe(400);
    });
  });

  describe("WebSocket functionality in Workers", () => {
    it("should complete close handshake when client disconnects", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "GET",
        headers: { Upgrade: "websocket" },
      });

      const ws = response.webSocket!;
      ws.accept();

      const closeEvent = new Promise<CloseEvent>((resolve) => {
        ws.addEventListener("close", (event) => resolve(event as CloseEvent));
      });

      ws.close(1000, "normal closure");

      const event = await closeEvent;
      expect(event.wasClean).toBe(true);
    });

    it("should upgrade WebSocket connection with 101 response", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "GET",
        headers: { Upgrade: "websocket" },
      });

      expect(response.status).toBe(101);
    });

    it("should handle WebSocket RPC round-trip", async () => {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "GET",
        headers: { Upgrade: "websocket" },
      });

      expect(response.status).toBe(101);
      const ws = response.webSocket;
      if (!ws) throw new Error("WebSocket not available in response");
      ws.accept();

      using client = newWebSocketRpcSession(ws);
      expect(await client.call(add, [5, 3])).toBe(8);
    });

    it("should support bidirectional communication over WebSocket", async () => {
      const response = await SELF.fetch("http://localhost/bidirectional", {
        method: "GET",
        headers: { Upgrade: "websocket" },
      });

      const ws = response.webSocket;
      if (!ws) throw new Error("WebSocket not available");
      ws.accept();

      using client = newWebSocketRpcSession(
        ws,
        createRpcHandler({ getMultiplier }, { getMultiplier: () => 10 }),
      );

      expect(await client.call(addWithClientMultiplier, [2, 3])).toBe(50);
    });

    it("should send bidirectional notifications via session.notify over WebSocket", async () => {
      const receivedEvents: Array<string> = [];
      let resolveEvent!: (msg: string) => void;
      const eventReceived = new Promise<string>((resolve) => {
        resolveEvent = resolve;
      });

      const clientApi = { onEvent };
      const serverApi = { triggerPush };

      const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(
        new Request("http://localhost/rpc", { headers: { Upgrade: "websocket" } }),
        (server) =>
          createRpcHandler(serverApi, {
            triggerPush: ({ msg }) => {
              server.notify(onEvent, { msg });
              return "pushed";
            },
          }),
      );
      if (!upgrade.ok) throw new Error("Expected upgrade");

      const socket = upgrade.response.webSocket!;
      socket.accept();
      using client = newWebSocketRpcSession<typeof serverApi>(
        socket,
        createRpcHandler(clientApi, {
          onEvent: ({ msg }) => {
            receivedEvents.push(msg);
            resolveEvent(msg);
          },
        }),
      );

      try {
        expect(await client.call(triggerPush, { msg: "hello-push" })).toBe("pushed");
        expect(await eventReceived).toBe("hello-push");
        expect(receivedEvents).toEqual(["hello-push"]);
      } finally {
        upgrade.session.close();
      }
    });
  });

  describe("WebSocket session lifecycle", () => {
    async function createWebSocketSession() {
      const response = await SELF.fetch("http://localhost/rpc", {
        method: "GET",
        headers: { Upgrade: "websocket" },
      });
      const ws = response.webSocket;
      if (!ws) throw new Error("WebSocket not available");
      ws.accept();
      return newWebSocketRpcSession(ws);
    }

    it("should close session via Symbol.dispose", async () => {
      const session = await createWebSocketSession();
      expect(typeof session[Symbol.dispose]).toBe("function");
      expect(await session.call(add, [1, 2])).toBe(3);

      session[Symbol.dispose]();
      await expect(session.call(add, [1, 2])).rejects.toThrow();
    });

    it("should close session via close()", async () => {
      const session = await createWebSocketSession();
      expect(await session.call(add, [1, 2])).toBe(3);

      session.close();
      await expect(session.call(add, [1, 2])).rejects.toThrow();
    });
  });

  describe("Symbol.dispose in Workers runtime", () => {
    it("should have Symbol.dispose as a function on HTTP batch client", () => {
      const session = newHttpBatchRpcSession({
        transport: async (body: string) => {
          const response = await SELF.fetch("http://localhost/rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          });
          return response.text();
        },
      });

      expect(typeof session[Symbol.dispose]).toBe("function");
      session[Symbol.dispose]();
    });
  });
});

describe("WebSocket public handler errors", () => {
  it("applies each peer's serializer to incoming calls without requiring onError", async () => {
    const serverHandler = createRpcHandler(
      { fail },
      {
        fail: () => {
          throw new Error("private server detail");
        },
      },
    );
    const clientHandler = createRpcHandler(
      { fail },
      {
        fail: () => {
          throw new Error("private client detail");
        },
      },
    );

    const upgrade = newWorkersWebSocketRpcSession(
      new Request("http://localhost/rpc", { headers: { Upgrade: "websocket" } }),
      serverHandler,
      {
        serializeError: (_error, methodName) => ({
          code: -32603,
          message: `Server could not complete ${methodName}`,
        }),
      },
    );
    if (!upgrade.ok) throw new Error("Expected upgrade");

    const socket = upgrade.response.webSocket!;
    socket.accept();
    using client = newWebSocketRpcSession(socket, clientHandler, {
      serializeError: (_error, methodName) => ({
        code: -32001,
        message: `Client could not complete ${methodName}`,
        data: { retry: false },
      }),
    });
    try {
      await expect(client.call(fail)).rejects.toMatchObject({
        code: -32603,
        message: "Server could not complete fail",
        data: undefined,
      });
      await expect(upgrade.session.call(fail)).rejects.toMatchObject({
        code: -32001,
        message: "Client could not complete fail",
        data: { retry: false },
      });
    } finally {
      upgrade.session.close();
    }
  });
});
