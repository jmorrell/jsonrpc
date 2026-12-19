import { describe, it, expect, vi } from "vitest";
import {
  createRequest,
  createRpcHandler,
  isJsonRpcRequest,
  isJsonRpcResponse,
  method,
  notification,
  processRpc,
  RpcError,
  RpcProtocolError,
} from "../core.js";
import type { JsonRpcResponse, RpcCaller, RpcHandlerContext } from "../core.js";

// --- isJsonRpcResponse ---

describe("isJsonRpcResponse", () => {
  it("accepts a success response", () => {
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: 1, result: 42 })).toBe(true);
  });

  it("accepts an error response", () => {
    expect(
      isJsonRpcResponse({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32600, message: "Invalid Request" },
      }),
    ).toBe(true);
  });

  it("accepts null id", () => {
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: null, result: "ok" })).toBe(true);
  });

  it("rejects missing jsonrpc", () => {
    expect(isJsonRpcResponse({ id: 1, result: 42 })).toBe(false);
  });

  it("rejects wrong jsonrpc version", () => {
    expect(isJsonRpcResponse({ jsonrpc: "1.0", id: 1, result: 42 })).toBe(false);
  });

  it("rejects missing id", () => {
    expect(isJsonRpcResponse({ jsonrpc: "2.0", result: 42 })).toBe(false);
  });

  it("rejects non-object", () => {
    expect(isJsonRpcResponse(null)).toBe(false);
    expect(isJsonRpcResponse(42)).toBe(false);
    expect(isJsonRpcResponse("hello")).toBe(false);
  });

  it("rejects response with both result and error", () => {
    expect(
      isJsonRpcResponse({
        jsonrpc: "2.0",
        id: 1,
        result: 42,
        error: { code: -1, message: "err" },
      }),
    ).toBe(false);
  });

  it("rejects error response with invalid error object", () => {
    expect(isJsonRpcResponse({ jsonrpc: "2.0", id: 1, error: "not an object" })).toBe(false);
  });
});

// --- isJsonRpcRequest ---

describe("isJsonRpcRequest", () => {
  it("accepts a valid request with all fields", () => {
    expect(
      isJsonRpcRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "add",
        params: [1, 2],
      }),
    ).toBe(true);
  });

  it("accepts a valid request without params", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: "add" })).toBe(true);
  });

  it("accepts a notification (no id)", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", method: "notify" })).toBe(true);
  });

  it("accepts id: null", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", id: null, method: "add" })).toBe(true);
  });

  it("accepts string id", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", id: "abc", method: "add" })).toBe(true);
  });

  it("rejects missing jsonrpc", () => {
    expect(isJsonRpcRequest({ id: 1, method: "add" })).toBe(false);
  });

  it("rejects wrong jsonrpc version", () => {
    expect(isJsonRpcRequest({ jsonrpc: "1.0", id: 1, method: "add" })).toBe(false);
  });

  it("rejects missing method", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", id: 1 })).toBe(false);
  });

  it("rejects non-string method", () => {
    expect(isJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: 123 })).toBe(false);
  });

  it("accepts named params (object)", () => {
    expect(
      isJsonRpcRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "add",
        params: { a: 1 },
      }),
    ).toBe(true);
    expect(
      isJsonRpcRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "add",
        params: {},
      }),
    ).toBe(true);
  });

  it("rejects primitive params", () => {
    for (const params of [null, 42, "hello", true]) {
      expect(
        isJsonRpcRequest({
          jsonrpc: "2.0",
          id: 1,
          method: "add",
          params,
        }),
      ).toBe(false);
    }
  });

  it("rejects invalid id types", () => {
    for (const id of [true, {}, []]) {
      expect(
        isJsonRpcRequest({
          jsonrpc: "2.0",
          id,
          method: "add",
        }),
      ).toBe(false);
    }
  });

  it("rejects null", () => {
    expect(isJsonRpcRequest(null)).toBe(false);
  });

  it("rejects primitives", () => {
    expect(isJsonRpcRequest(42)).toBe(false);
    expect(isJsonRpcRequest("hello")).toBe(false);
    expect(isJsonRpcRequest(true)).toBe(false);
  });
});

// --- createRequest ---

describe("createRequest", () => {
  it("creates a valid request with auto-incrementing ID", () => {
    let nextId = 1;
    const req1 = createRequest("add", [1, 2], () => nextId++);
    const req2 = createRequest("sub", [3, 1], () => nextId++);
    expect(req1).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "add",
      params: [1, 2],
    });
    expect(req2).toEqual({
      jsonrpc: "2.0",
      id: 2,
      method: "sub",
      params: [3, 1],
    });
  });

  it("omits params when none provided", () => {
    const req = createRequest("ping", undefined, () => 1);
    expect(req).toEqual({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect("params" in req).toBe(false);
  });

  it("preserves empty array params when explicitly provided", () => {
    const req = createRequest("echo", [], () => 1);
    expect(req).toEqual({ jsonrpc: "2.0", id: 1, method: "echo", params: [] });
  });

  it("creates request with named params (object)", () => {
    const req = createRequest("greet", { name: "World" }, () => 1);
    expect(req).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "greet",
      params: { name: "World" },
    });
  });

  it("preserves empty object params", () => {
    const req = createRequest("list", {}, () => 1);
    expect(req).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "list",
      params: {},
    });
  });

  it("creates notification (no id) when id generator is omitted", () => {
    const req = createRequest("logEvent", ["test"], undefined);
    expect(req.method).toBe("logEvent");
    expect(req.params).toEqual(["test"]);
    expect("id" in req).toBe(false);
  });
});

// --- descriptors & createRpcHandler ---

describe("method and notification descriptors", () => {
  it("rejects empty and rpc.-prefixed names", () => {
    expect(() => method("")).toThrow();
    expect(() => method("rpc.discover")).toThrow();
    expect(() => notification("")).toThrow();
    expect(() => notification("rpc.notify")).toThrow();
  });

  it("returns frozen descriptors with kind and name", () => {
    const ping = method("ping");
    const tick = notification("tick");
    expect(ping).toEqual({ kind: "method", name: "ping" });
    expect(tick).toEqual({ kind: "notification", name: "tick" });
    expect(Object.isFrozen(ping)).toBe(true);
    expect(Object.isFrozen(tick)).toBe(true);
  });

  it("rejects duplicate wire names in createRpcHandler", () => {
    const a = method("same");
    const b = method("same");
    expect(() => createRpcHandler({ a, b }, { a: () => {}, b: () => {} })).toThrow(/Duplicate/);
  });

  it("rejects missing handlers at runtime when called from untyped JS", () => {
    const ping = method("ping");
    expect(() => createRpcHandler({ ping }, {} as any)).toThrow(/Missing RPC handler/);
  });
});

// --- RpcError ---

describe("RpcError", () => {
  it("has correct properties", () => {
    const err = new RpcError("test error", -32600, { detail: "info" });
    expect(err.message).toBe("test error");
    expect(err.code).toBe(-32600);
    expect(err.data).toEqual({ detail: "info" });
    expect(err.name).toBe("RpcError");
    expect(err instanceof RpcError).toBe(true);
    expect(err instanceof Error).toBe(true);
  });
});

// --- processRpc ---

const add = method<[number, number], number>("add");
const subtract = method<[number, number], number>("subtract");
const greet = method<[string], string>("greet");
const throws = method<void, never>("throws");
const throwsWithCode = method<void, never>("throwsWithCode");
const returnsUndefined = method<void, undefined>("returnsUndefined");
const asyncAdd = method<[number, number], number>("asyncAdd");

const service = createRpcHandler(
  { add, subtract, greet, throws, throwsWithCode, returnsUndefined, asyncAdd },
  {
    add: ([a, b]) => a + b,
    subtract: ([a, b]) => a - b,
    greet: ([name]) => `Hello, ${name}!`,
    throws: () => {
      throw new Error("Something went wrong");
    },
    throwsWithCode: () => {
      throw Object.assign(new Error("Custom error"), { code: 42, data: { detail: "extra info" } });
    },
    returnsUndefined: () => undefined,
    asyncAdd: async ([a, b]) => a + b,
  },
);

describe("processRpc single requests", () => {
  it("returns success for a valid call", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "add", params: [3, 4] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: 7,
    });
  });

  it("returns success for an async method", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "asyncAdd", params: [3, 4] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: 7,
    });
  });

  it("returns method not found for unknown method", async () => {
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "nonexistent" }, service);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    });
  });

  it("returns error when handler throws", async () => {
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "throws" }, service);
    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Something went wrong" },
    });
  });

  it("extracts code, message, data from thrown errors", async () => {
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "throwsWithCode" }, service);
    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: {
        code: 42,
        message: "Custom error",
        data: { detail: "extra info" },
      },
    });
  });

  it("rejects rpc.-prefixed and Object.prototype names", async () => {
    for (const name of ["rpc.discover", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const result = await processRpc({ jsonrpc: "2.0", id: 1, method: name }, service);
      expect(result).toEqual({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32601, message: "Method not found" },
      });
    }
  });

  it("returns Invalid Request for primitives as input", async () => {
    for (const input of [42, "hello", true, null]) {
      const result = await processRpc(input, service);
      expect(result).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      });
    }
  });

  it("returns Invalid Request for invalid request objects", async () => {
    const result = await processRpc({ jsonrpc: "1.0", id: 1, method: "add" }, service);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    });
  });

  it("dispatches named params (object) as a single argument", async () => {
    const subtractNamed = method<{ minuend: number; subtrahend: number }, number>("subtractNamed");
    const handler = createRpcHandler(
      { subtractNamed },
      {
        subtractNamed: ({ minuend, subtrahend }) => minuend - subtrahend,
      },
    );
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "subtractNamed", params: { subtrahend: 23, minuend: 42 } },
      handler,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: 19,
    });
  });

  it("rejects primitive params with -32600", async () => {
    for (const params of [null, 42, "hello", true]) {
      const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "add", params }, service);
      expect(result).toEqual({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      });
    }
  });

  it("normalizes undefined result to null", async () => {
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "returnsUndefined" }, service);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: null,
    });
  });

  it("calls onError with HANDLER_ERROR and method name when handler throws", async () => {
    const onError = vi.fn();
    await processRpc({ jsonrpc: "2.0", id: 1, method: "throws" }, service, { onError });
    expect(onError).toHaveBeenCalledOnce();
    const err = onError.mock.calls[0][0];
    expect(err).toBeInstanceOf(RpcProtocolError);
    expect(err.code).toBe("HANDLER_ERROR");
    expect(err.method).toBe("throws");
    expect(err.cause).toBeInstanceOf(Error);
  });
});

// --- Notification & kind enforcement ---

describe("processRpc notifications and kind enforcement", () => {
  it("executes handler and returns null for a notification (no id member)", async () => {
    const fn = vi.fn();
    const doStuff = notification<[number, number]>("doStuff");
    const handler = createRpcHandler({ doStuff }, { doStuff: fn });
    const result = await processRpc({ jsonrpc: "2.0", method: "doStuff", params: [1, 2] }, handler);
    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith([1, 2]);
  });

  it("executes notification with named params (object)", async () => {
    const fn = vi.fn();
    const initialized = notification<{ ready: boolean }>("notifications/initialized");
    const handler = createRpcHandler({ initialized }, { initialized: fn });
    const result = await processRpc(
      { jsonrpc: "2.0", method: "notifications/initialized", params: { ready: true } },
      handler,
    );
    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith({ ready: true });
  });

  it("executes notification without params", async () => {
    const fn = vi.fn();
    const ping = notification("ping");
    const handler = createRpcHandler({ ping }, { ping: fn });
    const result = await processRpc({ jsonrpc: "2.0", method: "ping" }, handler);
    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith(undefined);
  });

  it("rejects a request with id targeting a Notification without calling it", async () => {
    const fn = vi.fn();
    const evt = notification("evt");
    const handler = createRpcHandler({ evt }, { evt: fn });
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "evt" }, handler);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it("drops a notification targeting a Method and reports METHOD_MISMATCH", async () => {
    const fn = vi.fn(() => 42);
    const getVal = method<void, number>("getVal");
    const handler = createRpcHandler({ getVal }, { getVal: fn });
    const onError = vi.fn();
    const result = await processRpc({ jsonrpc: "2.0", method: "getVal" }, handler, { onError });
    expect(result).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toMatchObject({
      code: "METHOD_MISMATCH",
      method: "getVal",
    });
  });

  it("returns null without error for notification targeting unknown or restricted names", async () => {
    const onError = vi.fn();
    for (const name of ["nonexistent", "rpc.internal", "constructor", "toString"]) {
      const result = await processRpc({ jsonrpc: "2.0", method: name }, service, { onError });
      expect(result).toBeNull();
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports HANDLER_ERROR via onError and returns null when notification handler throws", async () => {
    const onError = vi.fn();
    const serializeError = vi.fn();
    const boom = new Error("notification boom");
    const notify = notification("notify");
    const handler = createRpcHandler(
      { notify },
      {
        notify: () => {
          throw boom;
        },
      },
    );
    const result = await processRpc({ jsonrpc: "2.0", method: "notify" }, handler, {
      onError,
      serializeError,
    });
    expect(result).toBeNull();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toBeInstanceOf(RpcProtocolError);
    expect(onError.mock.calls[0][0].code).toBe("HANDLER_ERROR");
    expect(onError.mock.calls[0][0].cause).toBe(boom);
    expect(serializeError).not.toHaveBeenCalled();
  });

  it("id: null is NOT a notification — must produce a response", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: null, method: "add", params: [1, 2] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: null,
      result: 3,
    });
  });
});

// --- Optional decodeParams & paramsMode ---

describe("decodeParams and paramsMode", () => {
  it("transforms valid params before calling the handler", async () => {
    const trimName = method<{ name: string }, string>("trimName", {
      decodeParams: (input) => {
        if (typeof input !== "object" || input === null || Array.isArray(input)) {
          return { ok: false, message: "Expected object" };
        }
        if (typeof input.name !== "string") {
          return { ok: false, message: "Expected name string" };
        }
        return { ok: true, value: { name: input.name.trim() } };
      },
    });
    const handler = createRpcHandler({ trimName }, { trimName: ({ name }) => `Hi ${name}` });
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "trimName", params: { name: "  Ada  " } },
      handler,
    );
    expect(result).toEqual({ jsonrpc: "2.0", id: 1, result: "Hi Ada" });
  });

  it("returns -32602 (or custom code/data) without firing HANDLER_ERROR when decodeParams fails", async () => {
    const fn = vi.fn();
    const onError = vi.fn();
    const validated = method<{ count: number }, number>("validated", {
      decodeParams: (input) => {
        if (typeof input !== "object" || input === null || Array.isArray(input)) {
          return { ok: false, message: "Expected object", code: -32600, data: { field: "params" } };
        }
        if (typeof input.count !== "number") {
          return { ok: false, message: "count must be a number" };
        }
        return { ok: true, value: { count: input.count } };
      },
    });
    const handler = createRpcHandler({ validated }, { validated: fn });

    const r1 = await processRpc({ jsonrpc: "2.0", id: 1, method: "validated" }, handler, {
      onError,
    });
    expect(r1).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32600, message: "Expected object", data: { field: "params" } },
    });

    const r2 = await processRpc(
      { jsonrpc: "2.0", id: 2, method: "validated", params: { count: "bad" } },
      handler,
      { onError },
    );
    expect(r2).toEqual({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32602, message: "count must be a number" },
    });

    expect(fn).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports INVALID_PARAMS and returns null when notification decodeParams fails", async () => {
    const fn = vi.fn();
    const onError = vi.fn();
    const track = notification<{ event: string }>("track", {
      decodeParams: (input) => {
        if (
          typeof input !== "object" ||
          input === null ||
          Array.isArray(input) ||
          typeof input.event !== "string"
        ) {
          return { ok: false, message: "Invalid event" };
        }
        return { ok: true, value: { event: input.event } };
      },
    });
    const handler = createRpcHandler({ track }, { track: fn });
    const result = await processRpc({ jsonrpc: "2.0", method: "track", params: {} }, handler, {
      onError,
    });
    expect(result).toBeNull();
    expect(fn).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toMatchObject({ code: "INVALID_PARAMS", method: "track" });
  });

  it("paramsMode: 'named-only' rejects array params on requests and notifications", async () => {
    const onError = vi.fn();
    const ping = notification<unknown[]>("ping");
    const handler = createRpcHandler({ add, ping }, { add: ([a, b]) => a + b, ping: () => {} });

    const reqRes = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
      handler,
      { paramsMode: "named-only", onError },
    );
    expect(reqRes).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "Invalid params" },
    });

    const notifRes = await processRpc({ jsonrpc: "2.0", method: "ping", params: [1] }, handler, {
      paramsMode: "named-only",
      onError,
    });
    expect(notifRes).toBeNull();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0][0]).toMatchObject({ code: "INVALID_PARAMS", method: "ping" });
  });
});

// --- Middleware ---

describe("middleware", () => {
  it("exposes request context for single requests and 1-item batches, and batch context for multi-item batches", async () => {
    const contexts: RpcHandlerContext[] = [];
    const middleware = async <T>(ctx: RpcHandlerContext, next: () => Promise<T>) => {
      contexts.push(ctx);
      return next();
    };

    await processRpc({ jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] }, service, {
      middleware,
    });
    await processRpc([{ jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] }], service, {
      middleware,
    });
    await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        { jsonrpc: "2.0", id: 2, method: "subtract", params: [5, 3] },
      ],
      service,
      { middleware },
    );

    expect(contexts).toEqual([
      { kind: "request", method: "add" },
      { kind: "request", method: "add" },
      { kind: "batch", methods: ["add", "subtract"] },
    ]);
  });
});

// --- Batch tests ---

describe("processRpc batch", () => {
  it("processes array of valid requests", async () => {
    const result = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        { jsonrpc: "2.0", id: 2, method: "subtract", params: [5, 3] },
      ],
      service,
    );
    expect(result).toEqual([
      { jsonrpc: "2.0", id: 1, result: 3 },
      { jsonrpc: "2.0", id: 2, result: 2 },
    ]);
  });

  it("executes notifications and returns responses only for non-notifications in mixed batch", async () => {
    const fn = vi.fn();
    const logEvent = notification<[string]>("logEvent");
    const handler = createRpcHandler(
      { add, subtract, logEvent },
      { add: ([a, b]) => a + b, subtract: ([a, b]) => a - b, logEvent: fn },
    );
    const result = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        { jsonrpc: "2.0", method: "logEvent", params: ["test"] },
        { jsonrpc: "2.0", id: 2, method: "subtract", params: [5, 3] },
      ],
      handler,
    );
    expect(result).toEqual([
      { jsonrpc: "2.0", id: 1, result: 3 },
      { jsonrpc: "2.0", id: 2, result: 2 },
    ]);
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith(["test"]);
  });

  it("returns Invalid Request error for empty array", async () => {
    const result = await processRpc([], service);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    });
  });

  it("returns array of Invalid Request errors for non-object items", async () => {
    const result = await processRpc([1, 2, 3], service);
    expect(result).toEqual([
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
    ]);
  });

  it("handles mixed valid and invalid items in batch", async () => {
    const result = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        42,
        { jsonrpc: "2.0", id: 2, method: "subtract", params: [5, 3] },
      ],
      service,
    );
    expect(result).toEqual([
      { jsonrpc: "2.0", id: 1, result: 3 },
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { jsonrpc: "2.0", id: 2, result: 2 },
    ]);
  });

  it("executes all notifications and returns null for all-notification batch", async () => {
    const fn1 = vi.fn();
    const fn2 = vi.fn();
    const a = notification("a");
    const b = notification<{ ok: boolean }>("b");
    const handler = createRpcHandler({ a, b }, { a: fn1, b: fn2 });
    const result = await processRpc(
      [
        { jsonrpc: "2.0", method: "a" },
        { jsonrpc: "2.0", method: "b", params: { ok: true } },
      ],
      handler,
    );
    expect(result).toBeNull();
    expect(fn1).toHaveBeenCalledOnce();
    expect(fn2).toHaveBeenCalledOnce();
    expect(fn2).toHaveBeenCalledWith({ ok: true });
  });

  it("isolates errors: one handler throws, others succeed", async () => {
    const result = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        { jsonrpc: "2.0", id: 2, method: "throws" },
        { jsonrpc: "2.0", id: 3, method: "subtract", params: [5, 3] },
      ],
      service,
    );
    expect(result).toHaveLength(3);
    const arr = result as JsonRpcResponse[];
    expect(arr[0]).toEqual({ jsonrpc: "2.0", id: 1, result: 3 });
    expect(arr[1]).toMatchObject({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32000, message: "Something went wrong" },
    });
    expect(arr[2]).toEqual({ jsonrpc: "2.0", id: 3, result: 2 });
  });

  it("executes batch items concurrently", async () => {
    const order: number[] = [];
    const slow = method<void, string>("slow");
    const fast = method<void, string>("fast");
    const handler = createRpcHandler(
      { slow, fast },
      {
        slow: async () => {
          order.push(1);
          await new Promise((r) => setTimeout(r, 50));
          order.push(3);
          return "slow";
        },
        fast: async () => {
          order.push(2);
          return "fast";
        },
      },
    );
    const result = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "slow" },
        { jsonrpc: "2.0", id: 2, method: "fast" },
      ],
      handler,
    );
    expect(result).toEqual([
      { jsonrpc: "2.0", id: 1, result: "slow" },
      { jsonrpc: "2.0", id: 2, result: "fast" },
    ]);
    expect(order[0]).toBe(1);
    expect(order[1]).toBe(2);
  });
});

// --- RpcProtocolError ---

describe("RpcProtocolError", () => {
  it("extends Error and has correct name", () => {
    const err = new RpcProtocolError("PARSE_ERROR", "bad json");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(RpcProtocolError);
    expect(err.name).toBe("RpcProtocolError");
  });

  it("stores the error code and optional method", () => {
    const err = new RpcProtocolError("HANDLER_ERROR", "handler threw", { method: "foo" });
    expect(err.code).toBe("HANDLER_ERROR");
    expect(err.method).toBe("foo");
  });

  it("stores the cause when provided", () => {
    const cause = new TypeError("original");
    const err = new RpcProtocolError("SEND_FAILED", "send failed", { cause });
    expect(err.cause).toBe(cause);
  });

  it("cause is undefined when not provided", () => {
    const err = new RpcProtocolError("UNROUTABLE_MESSAGE", "bad msg");
    expect(err.cause).toBeUndefined();
  });

  it("HANDLER_ERROR wraps the original error as cause", async () => {
    const originalError = new Error("kaboom");
    const explode = method("explode");
    const handler = createRpcHandler(
      { explode },
      {
        explode: () => {
          throw originalError;
        },
      },
    );
    const onError = vi.fn();
    await processRpc({ jsonrpc: "2.0", id: 1, method: "explode" }, handler, { onError });
    expect(onError).toHaveBeenCalledOnce();
    const err = onError.mock.calls[0][0];
    expect(err).toBeInstanceOf(RpcProtocolError);
    expect(err.code).toBe("HANDLER_ERROR");
    expect(err.method).toBe("explode");
    expect(err.cause).toBe(originalError);
  });
});

// --- Compile-time type checks (verified by `tsc --noEmit`) ---

describe("type-level guarantees", () => {
  it("enforces descriptor kind, params, exhaustiveness, and contract scope", () => {
    const ping = method<void, string>("ping");
    const getItem = method<{ id: string }, { title: string }>("getItem");
    const itemUpdated = notification<{ id: string }>("itemUpdated");
    const outside = method<void, number>("outside");

    const api = { ping, getItem, itemUpdated };

    const _checkTypes = (caller: RpcCaller<typeof api>) => {
      // Missing handler is a compile-time error
      createRpcHandler(
        api,
        // @ts-expect-error missing itemUpdated handler
        {
          ping: () => "pong",
          getItem: ({ id }) => ({ title: id }),
        },
      );

      createRpcHandler(api, {
        ping: () => "pong",
        getItem: ({ id }) => ({ title: id }),
        itemUpdated: () => {},
        // @ts-expect-error extra unknown handler key
        extra: () => {},
      });

      // Primitive params are rejected per JSON-RPC 2.0 §4.2
      // @ts-expect-error primitive string is not allowed as RPC params
      method<string, number>("badString");
      // @ts-expect-error primitive number is not allowed as RPC params
      notification<number>("badNumber");

      // Valid calls
      const _p: Promise<string> = caller.call(ping);
      const _i: Promise<{ title: string }> = caller.call(getItem, { id: "1" });
      caller.notify(itemUpdated, { id: "1" });
      void _p;
      void _i;

      // @ts-expect-error cannot call() a Notification
      caller.call(itemUpdated, { id: "1" });
      // @ts-expect-error cannot notify() a Method
      caller.notify(getItem, { id: "1" });
      // @ts-expect-error void-param method rejects extra argument
      caller.call(ping, {});
      // @ts-expect-error required params cannot be omitted
      caller.call(getItem);
      // @ts-expect-error out-of-contract descriptor rejected
      caller.call(outside);
    };
    void _checkTypes;

    expect(true).toBe(true);
  });
});
