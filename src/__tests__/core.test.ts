import { describe, it, expect, vi } from "vitest";
import {
  createRequest,
  createRpcHandler,
  isJsonRpcRequest,
  isJsonRpcResponse,
  processRpc,
  RpcError,
  RpcProtocolError,
} from "../core.js";
import type { Decoder, JsonRpcResponse, RpcCaller, RpcHandlerContext } from "../core.js";
import { newHttpBatchRpcSession } from "../http-batch.js";
import { newWebSocketRpcSession, newWorkersWebSocketRpcSession } from "../websocket.js";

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

// --- createRpcHandler runtime guards ---

describe("createRpcHandler", () => {
  it("rejects empty and rpc.-prefixed names at runtime", () => {
    expect(() => createRpcHandler({ methods: { "": () => {} } } as any)).toThrow(/non-empty/);
    expect(() => createRpcHandler({ methods: { "rpc.discover": () => {} } } as any)).toThrow(
      /reserved prefix/,
    );
    expect(() => createRpcHandler({ notifications: { "rpc.notify": () => {} } } as any)).toThrow(
      /reserved prefix/,
    );
  });

  it("rejects duplicate wire names across methods and notifications at runtime", () => {
    expect(() =>
      createRpcHandler({
        methods: { same: () => 1 },
        notifications: { same: () => {} },
      } as any),
    ).toThrow(/Duplicate/);
  });

  it("rejects non-function handlers at runtime", () => {
    expect(() => createRpcHandler({ methods: { bad: 42 } } as any)).toThrow(/Missing RPC handler/);
  });

  it("rejects class instances at runtime instead of silently registering zero methods", () => {
    class ServiceImpl {
      ping() {
        return "pong";
      }
    }
    interface Simple {
      methods: { ping(): string };
    }
    expect(() => createRpcHandler<Simple>({ methods: new ServiceImpl() })).toThrow(
      /plain object, not a class instance/,
    );
  });

  it("rejects unknown or non-function decoders at runtime", () => {
    interface Simple {
      methods: { ping(): string };
    }
    expect(() =>
      createRpcHandler<Simple>({ methods: { ping: () => "pong" } }, {
        decoders: { nonexistent: () => ({ ok: true, value: undefined }) },
      } as any),
    ).toThrow(/unregistered/);

    expect(() =>
      createRpcHandler<Simple>({ methods: { ping: () => "pong" } }, {
        decoders: { ping: "not-a-fn" },
      } as any),
    ).toThrow(/must be a function/);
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

interface TestServiceContract {
  methods: {
    add(params: [number, number]): number;
    subtract(params: [number, number]): number;
    greet(params: [string]): string;
    throws(): never;
    throwsWithCode(): never;
    returnsUndefined(): undefined;
    asyncAdd(params: [number, number]): Promise<number>;
  };
}

const service = createRpcHandler<TestServiceContract>({
  methods: {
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
});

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
    interface NamedContract {
      methods: {
        subtractNamed(params: { minuend: number; subtrahend: number }): number;
      };
    }
    const handler = createRpcHandler<NamedContract>({
      methods: {
        subtractNamed: ({ minuend, subtrahend }) => minuend - subtrahend,
      },
    });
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
    interface C {
      notifications: { doStuff(params: [number, number]): void };
    }
    const handler = createRpcHandler<C>({ notifications: { doStuff: fn } });
    const result = await processRpc({ jsonrpc: "2.0", method: "doStuff", params: [1, 2] }, handler);
    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith([1, 2]);
  });

  it("executes notification with named params (object)", async () => {
    const fn = vi.fn();
    interface C {
      notifications: { "notifications/initialized"(params: { ready: boolean }): void };
    }
    const handler = createRpcHandler<C>({
      notifications: { "notifications/initialized": fn },
    });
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
    interface C {
      notifications: { ping(): void };
    }
    const handler = createRpcHandler<C>({ notifications: { ping: fn } });
    const result = await processRpc({ jsonrpc: "2.0", method: "ping" }, handler);
    expect(result).toBeNull();
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith();
  });

  it("rejects a request with id targeting a notification without calling it", async () => {
    const fn = vi.fn();
    interface C {
      notifications: { evt(): void };
    }
    const handler = createRpcHandler<C>({ notifications: { evt: fn } });
    const result = await processRpc({ jsonrpc: "2.0", id: 1, method: "evt" }, handler);
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32601, message: "Method not found" },
    });
    expect(fn).not.toHaveBeenCalled();
  });

  it("drops a notification targeting a method and reports METHOD_MISMATCH", async () => {
    const fn = vi.fn(() => 42);
    interface C {
      methods: { getVal(): number };
    }
    const handler = createRpcHandler<C>({ methods: { getVal: fn } });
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
    interface C {
      notifications: { notify(): void };
    }
    const handler = createRpcHandler<C>({
      notifications: {
        notify: () => {
          throw boom;
        },
      },
    });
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

// --- Optional decoders & paramsMode ---

describe("decoders and paramsMode", () => {
  it("transforms valid params before calling the handler", async () => {
    interface C {
      methods: { trimName(params: { name: string }): string };
    }
    const decodeName: Decoder<{ name: string }> = (input) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return { ok: false, message: "Expected object" };
      }
      if (!("name" in input) || typeof input.name !== "string") {
        return { ok: false, message: "Expected name string" };
      }
      return { ok: true, value: { name: input.name.trim() } };
    };
    const handler = createRpcHandler<C>(
      { methods: { trimName: ({ name }) => `Hi ${name}` } },
      { decoders: { trimName: decodeName } },
    );
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "trimName", params: { name: "  Ada  " } },
      handler,
    );
    expect(result).toEqual({ jsonrpc: "2.0", id: 1, result: "Hi Ada" });
  });

  it("returns -32602 (or custom code/data) without firing HANDLER_ERROR when decoder fails", async () => {
    const fn = vi.fn();
    const onError = vi.fn();
    interface C {
      methods: { validated(params: { count: number }): number };
    }
    const handler = createRpcHandler<C>(
      { methods: { validated: fn } },
      {
        decoders: {
          validated: (input) => {
            if (typeof input !== "object" || input === null || Array.isArray(input)) {
              return {
                ok: false,
                message: "Expected object",
                code: -32600,
                data: { field: "params" },
              };
            }
            if (!("count" in input) || typeof input.count !== "number") {
              return { ok: false, message: "count must be a number" };
            }
            return { ok: true, value: { count: input.count } };
          },
        },
      },
    );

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

  it("reports INVALID_PARAMS and returns null when notification decoder fails", async () => {
    const fn = vi.fn();
    const onError = vi.fn();
    interface C {
      notifications: { track(params: { event: string }): void };
    }
    const handler = createRpcHandler<C>(
      { notifications: { track: fn } },
      {
        decoders: {
          track: (input) => {
            if (
              typeof input !== "object" ||
              input === null ||
              Array.isArray(input) ||
              !("event" in input) ||
              typeof input.event !== "string"
            ) {
              return { ok: false, message: "Invalid event" };
            }
            return { ok: true, value: { event: input.event } };
          },
        },
      },
    );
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
    interface C {
      methods: { add(params: [number, number]): number };
      notifications: { ping(params: unknown[]): void };
    }
    const handler = createRpcHandler<C>({
      methods: { add: ([a, b]) => a + b },
      notifications: { ping: () => {} },
    });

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

  it("catches a throwing param decoder on requests and notifications without rejecting processRpc", async () => {
    const onError = vi.fn();
    const boom = new Error("decoder crashed");
    interface C {
      methods: { parse(params: { id: string }): string };
      notifications: { notify(params: { id: string }): void };
    }
    const handler = createRpcHandler<C>(
      {
        methods: { parse: ({ id }) => id },
        notifications: { notify: () => {} },
      },
      {
        decoders: {
          parse: () => {
            throw boom;
          },
          notify: () => {
            throw boom;
          },
        },
      },
    );

    const reqRes = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "parse", params: { id: "a" } },
      handler,
      { onError },
    );
    expect(reqRes).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "decoder crashed" },
    });

    const notifRes = await processRpc(
      { jsonrpc: "2.0", method: "notify", params: { id: "a" } },
      handler,
      { onError },
    );
    expect(notifRes).toBeNull();
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[0][0]).toMatchObject({
      code: "HANDLER_ERROR",
      method: "parse",
      cause: boom,
    });
    expect(onError.mock.calls[1][0]).toMatchObject({
      code: "HANDLER_ERROR",
      method: "notify",
      cause: boom,
    });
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

  it("turns thrown middleware errors into JSON-RPC error responses (or null for notifications)", async () => {
    const onError = vi.fn();
    const unauthorized = new RpcError("Unauthorized", -32001);
    const denyMiddleware = async <T>(_ctx: RpcHandlerContext, _next: () => Promise<T>) => {
      throw unauthorized;
    };

    interface NotifContract {
      notifications: { ping(): void };
    }
    const notifHandler = createRpcHandler<NotifContract>({ notifications: { ping: () => {} } });

    const singleRes = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
      service,
      { middleware: denyMiddleware, onError },
    );
    expect(singleRes).toEqual({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32001, message: "Unauthorized" },
    });

    const notifRes = await processRpc({ jsonrpc: "2.0", method: "ping" }, notifHandler, {
      middleware: denyMiddleware,
      onError,
    });
    expect(notifRes).toBeNull();

    const batchRes = await processRpc(
      [
        { jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] },
        { jsonrpc: "2.0", id: 2, method: "subtract", params: [5, 3] },
      ],
      service,
      { middleware: denyMiddleware, onError },
    );
    expect(batchRes).toEqual([
      { jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Unauthorized" } },
      { jsonrpc: "2.0", id: 2, error: { code: -32001, message: "Unauthorized" } },
    ]);

    const notifBatchRes = await processRpc(
      [
        { jsonrpc: "2.0", method: "ping" },
        { jsonrpc: "2.0", method: "ping" },
      ],
      notifHandler,
      { middleware: denyMiddleware, onError },
    );
    expect(notifBatchRes).toBeNull();
    expect(onError).toHaveBeenCalledTimes(4);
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
    interface C {
      methods: {
        add(params: [number, number]): number;
        subtract(params: [number, number]): number;
      };
      notifications: {
        logEvent(params: [string]): void;
      };
    }
    const handler = createRpcHandler<C>({
      methods: { add: ([a, b]) => a + b, subtract: ([a, b]) => a - b },
      notifications: { logEvent: fn },
    });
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
    interface C {
      notifications: {
        a(): void;
        b(params: { ok: boolean }): void;
      };
    }
    const handler = createRpcHandler<C>({ notifications: { a: fn1, b: fn2 } });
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
    interface C {
      methods: {
        slow(): Promise<string>;
        fast(): Promise<string>;
      };
    }
    const handler = createRpcHandler<C>({
      methods: {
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
    });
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
    interface C {
      methods: { explode(): void };
    }
    const handler = createRpcHandler<C>({
      methods: {
        explode: () => {
          throw originalError;
        },
      },
    });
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
  it("enforces pure-type contract method/notification separation, params, exhaustiveness, decoders, and interface compatibility", () => {
    // 1. Standard pure-type contract with optional notifications section
    interface MyContract {
      methods: {
        hello(params: { name: string }): string;
        helloAsync(params: { name: string }): Promise<string>;
        ping(): { ok: true };
        voidParam(params: void): "ok";
        list(params?: { limit?: number }): string[];
        add(params: [number, number]): number;
      };
      notifications?: {
        logEvent(params: { message: string }): void;
        heartbeat(): void;
      };
    }

    // 2. Separate TypeScript interfaces (no implicit index signature) plugged into methods/notifications
    interface SaveRequest {
      url: string;
    }
    interface SaveResponse {
      id: string;
    }
    interface MagpieService {
      saveItem(request: SaveRequest): Promise<SaveResponse>;
      listItems(request?: { limit?: number }): Promise<SaveResponse[]>;
      ping(): Promise<{ ok: true }>;
      listTokens(request: Record<string, never>): Promise<string[]>;
    }
    interface MagpieNotifications {
      itemUpdated(params: { id: string }): void;
    }
    interface MagpieContract {
      methods: MagpieService;
      notifications: MagpieNotifications;
    }

    // 3. Methods-only and notifications-only contracts
    interface MethodsOnly {
      methods: {
        hello(params: { name: string }): string;
      };
    }
    interface NotificationsOnly {
      notifications: {
        tick(): void;
      };
    }

    // Exact-type equality helper so `any` cannot silently satisfy positive return-type assertions
    type Equal<A, B> =
      (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
    const assertExact = <T extends true>(_v?: T) => {};

    const _checkTypes = (
      caller: RpcCaller<MyContract>,
      req: Request,
      ws: WebSocket,
      decodeHello: Decoder<{ name: string }>,
      decodeLog: Decoder<{ message: string }>,
    ) => {
      // Valid calls & notifications (verified with exact type equality, not mere assignability)
      const g = caller.call("hello", { name: "World" });
      const ga = caller.call("helloAsync", { name: "World" });
      const p = caller.call("ping");
      const v = caller.call("voidParam");
      const l1 = caller.call("list");
      const l2 = caller.call("list", { limit: 10 });
      const a = caller.call("add", [1, 2]);
      assertExact<Equal<typeof g, Promise<string>>>();
      assertExact<Equal<typeof ga, Promise<string>>>();
      assertExact<Equal<typeof p, Promise<{ ok: true }>>>();
      assertExact<Equal<typeof v, Promise<"ok">>>();
      assertExact<Equal<typeof l1, Promise<string[]>>>();
      assertExact<Equal<typeof l2, Promise<string[]>>>();
      assertExact<Equal<typeof a, Promise<number>>>();
      caller.notify("logEvent", { message: "hi" });
      caller.notify("heartbeat");

      // Union method names are rejected so mismatched params cannot cross methods
      const unionMethod = "hello" as "hello" | "add";
      // @ts-expect-error union method name rejected
      caller.call(unionMethod, { name: "World" });

      // Client compile-time errors:
      // @ts-expect-error cannot call() a notification
      caller.call("logEvent", { message: "hi" });
      // @ts-expect-error cannot notify() a method
      caller.notify("hello", { name: "World" });
      // @ts-expect-error nonsensical unknown method name
      caller.call("nonsense");
      // @ts-expect-error nonsensical unknown notification name
      caller.notify("nonsense");
      // @ts-expect-error invalid param payload
      caller.call("hello", { bad: 1 });
      // @ts-expect-error required params cannot be omitted
      caller.call("hello");
      // @ts-expect-error void-param method rejects extra argument
      caller.call("ping", {});
      // @ts-expect-error void-param notification rejects extra argument
      caller.notify("heartbeat", {});
      // @ts-expect-error multi-arg call instead of tuple param
      caller.call("add", 1, 2);

      // Server handler exhaustiveness & excess property checks:
      createRpcHandler<MyContract>(
        {
          methods: {
            hello: ({ name }) => `Hello, ${name}!`,
            helloAsync: async ({ name }) => `Hello, ${name}!`,
            ping: () => ({ ok: true }),
            voidParam: () => "ok",
            list: (params) => (params?.limit ? ["a"] : []),
            add: ([a, b]) => a + b,
          },
          notifications: {
            logEvent: ({ message }) => void message,
            heartbeat: () => {},
          },
        },
        {
          decoders: {
            hello: decodeHello,
            logEvent: decodeLog,
            // @ts-expect-error decoder return type must match method params
            add: decodeHello,
          },
        },
      );

      createRpcHandler<MethodsOnly>(
        {
          methods: {
            hello: ({ name }) => `Hello, ${name}!`,
          },
        },
        {
          decoders: {
            // @ts-expect-error unknown decoder key rejected
            nonsense: decodeHello,
          },
        },
      );

      // @ts-expect-error missing notifications section when contract declares notifications
      createRpcHandler<MyContract>({
        methods: {
          hello: ({ name }) => name,
          helloAsync: async ({ name }) => name,
          ping: () => ({ ok: true }),
          voidParam: () => "ok",
          list: () => [],
          add: ([a, b]) => a + b,
        },
      });

      createRpcHandler<MethodsOnly>({
        // @ts-expect-error missing required method key
        methods: {},
      });

      createRpcHandler<MethodsOnly>({
        methods: {
          hello: ({ name }) => name,
          // @ts-expect-error extra unknown method key
          extra: () => "nope",
        },
      });

      createRpcHandler<MethodsOnly>({
        methods: { hello: ({ name }) => name },
        notifications: {
          // @ts-expect-error extra notification key on methods-only contract
          extra: () => {},
        },
      });

      createRpcHandler<NotificationsOnly>({
        notifications: { tick: () => {} },
      });

      createRpcHandler<NotificationsOnly>({
        methods: {
          // @ts-expect-error extra method key on notifications-only contract
          extra: () => 1,
        },
        notifications: { tick: () => {} },
      });

      // Separate `interface` plugged into `methods:` works with HTTP, WebSocket, and createRpcHandler
      const magpieHttp = newHttpBatchRpcSession<MagpieContract>({
        url: "https://example.com/api",
        resultDecoders: {
          saveItem: (input) =>
            typeof input === "object" &&
            input !== null &&
            "id" in input &&
            typeof input.id === "string"
              ? { ok: true, value: { id: input.id } }
              : { ok: false, message: "invalid" },
          // @ts-expect-error wrong result decoder return type
          ping: () => ({ ok: true, value: 123 }),
        },
      });
      newHttpBatchRpcSession<MagpieContract>({
        url: "https://example.com/api",
        resultDecoders: {
          // @ts-expect-error notification cannot have a resultDecoder
          itemUpdated: () => ({ ok: true, value: undefined }),
        },
      });
      newHttpBatchRpcSession<MagpieContract>({
        url: "https://example.com/api",
        resultDecoders: {
          // @ts-expect-error unknown method in resultDecoders
          nonsense: () => ({ ok: true, value: 1 }),
        },
      });
      const _ms1: Promise<SaveResponse> = magpieHttp.call("saveItem", {
        url: "https://example.com",
      });
      const _ms2: Promise<SaveResponse[]> = magpieHttp.call("listItems");
      const _ms3: Promise<{ ok: true }> = magpieHttp.call("ping");
      const _ms4: Promise<string[]> = magpieHttp.call("listTokens", {});
      magpieHttp.notify("itemUpdated", { id: "1" });
      // @ts-expect-error invalid call on interface contract
      magpieHttp.call("nonsense");

      const magpieWs = newWebSocketRpcSession<MagpieContract>(ws, undefined, {
        resultDecoders: {
          ping: () => ({ ok: true, value: { ok: true } }),
        },
      });
      const _ws1: Promise<SaveResponse> = magpieWs.call("saveItem", { url: "https://example.com" });
      magpieWs.notify("itemUpdated", { id: "1" });

      const magpieHandler = createRpcHandler<MagpieContract>({
        methods: {
          saveItem: async ({ url }) => ({ id: url }),
          listItems: async () => [],
          ping: async () => ({ ok: true }),
          listTokens: async () => [],
        },
        notifications: {
          itemUpdated: ({ id }) => void id,
        },
      });

      const upgrade = newWorkersWebSocketRpcSession<MagpieContract>(req, magpieHandler);
      // @ts-expect-error cannot access session before narrowing upgrade.ok
      void upgrade.session;
      if (upgrade.ok) {
        const _ws2: Promise<{ ok: true }> = upgrade.session.call("ping");
        void _ws2;
      }

      // Raw plain object rejected where RpcHandler is required
      // @ts-expect-error raw service object is not an RpcHandler
      processRpc({}, { ping: () => "pong" });

      // Invalid contract shapes rejected per JSON-RPC 2.0 §4.2
      interface BadStringParam {
        methods: { greet(name: string): string };
      }
      interface BadOptionalPrimitive {
        methods: { greet(name?: number): string };
      }
      interface BadNullParam {
        methods: { bad(x: null): void };
      }
      interface BadFunctionParam {
        methods: { bad(fn: () => void): void };
      }
      interface BadDateParam {
        methods: { when(d: Date): void };
      }
      interface BadEmptyName {
        methods: { "": () => void };
      }
      interface BadMultiArg {
        methods: { add(a: number, b: number): number };
      }
      interface BadOverlap {
        methods: { dup(): string };
        notifications: { dup(): void };
      }
      interface BadReserved {
        methods: { "rpc.discover"(): string };
      }
      interface BadNotifReturn {
        notifications: { log(params: { msg: string }): string };
      }

      // @ts-expect-error primitive string param rejected
      newHttpBatchRpcSession<BadStringParam>("https://example.com/api");
      // @ts-expect-error optional primitive param rejected
      newHttpBatchRpcSession<BadOptionalPrimitive>("https://example.com/api");
      // @ts-expect-error null param rejected
      newHttpBatchRpcSession<BadNullParam>("https://example.com/api");
      // @ts-expect-error function param rejected
      newHttpBatchRpcSession<BadFunctionParam>("https://example.com/api");
      // @ts-expect-error Date param rejected (serializes to string on the wire)
      newHttpBatchRpcSession<BadDateParam>("https://example.com/api");
      // @ts-expect-error empty method name rejected
      newHttpBatchRpcSession<BadEmptyName>("https://example.com/api");
      // @ts-expect-error multi-arg method rejected
      newHttpBatchRpcSession<BadMultiArg>("https://example.com/api");
      // @ts-expect-error overlapping method/notification name rejected
      newHttpBatchRpcSession<BadOverlap>("https://example.com/api");
      // @ts-expect-error rpc.-prefixed method name rejected
      newHttpBatchRpcSession<BadReserved>("https://example.com/api");
      // @ts-expect-error notification returning non-void rejected
      newHttpBatchRpcSession<BadNotifReturn>("https://example.com/api");

      // Explicit `any` param remains usable without opaque constraint errors
      interface AnyParamContract {
        methods: { raw(params: any): string };
      }
      const anyClient = newHttpBatchRpcSession<AnyParamContract>("https://example.com/api");
      const anyRes = anyClient.call("raw", { anything: 1 });
      assertExact<Equal<typeof anyRes, Promise<string>>>();

      void [_ms1, _ms2, _ms3, _ms4, _ws1];
    };
    void _checkTypes;

    expect(true).toBe(true);
  });
});
