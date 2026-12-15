import { describe, it, expect, vi } from "vitest";
import { processRpc } from "../core.js";
import type { JsonRpcResponse } from "../core.js";
import { newHttpBatchRpcResponse } from "../http-batch.js";

// Service for spec compliance tests
const service = {
  subtract(a: number | { minuend: number; subtrahend: number }, b?: number) {
    if (typeof a === "object" && a !== null) {
      return a.minuend - a.subtrahend;
    }
    return a - (b ?? 0);
  },
  update(..._args: any[]) {
    // no return
  },
  sum(...args: number[]) {
    return args.reduce((a, b) => a + b, 0);
  },
  get_data() {
    return ["hello", 5];
  },
  notify_hello(_x: number) {
    // notification handler
  },
  notify_sum(..._args: number[]) {
    // notification handler
  },
};

describe("spec compliance: error codes", () => {
  it("-32700 Parse error (via newHttpBatchRpcResponse)", async () => {
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: '{"jsonrpc": "2.0", "method": "foobar, "id": "1"}',
    });
    const res = await newHttpBatchRpcResponse(req, service);
    const json = (await res.json()) as any; // Response.json() returns unknown
    expect(json.error.code).toBe(-32700);
    expect(json.error.message).toBe("Parse error");
    expect(json.id).toBeNull();
  });

  it("-32600 Invalid Request", async () => {
    const result = await processRpc({ jsonrpc: "2.0", method: 1, id: "1" }, service);
    expect(result).toMatchObject({
      error: { code: -32600, message: "Invalid Request" },
    });
  });

  it("-32601 Method not found", async () => {
    const result = await processRpc({ jsonrpc: "2.0", method: "nonexistent", id: "1" }, service);
    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: "1",
      error: { code: -32601, message: "Method not found" },
    });
  });

  it("-32600 Invalid Request: primitive params rejected", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", method: "subtract", params: "not-structured", id: "1" },
      service,
    );
    expect(result).toMatchObject({
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    });
  });

  it("-32603 Internal error: handler throws non-Error", async () => {
    const svc = {
      broken() {
        throw "just a string";
      },
    };
    const result = await processRpc({ jsonrpc: "2.0", method: "broken", id: 1 }, svc);
    expect(result).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000 },
    });
  });
});

describe("spec compliance: ID types", () => {
  it("string id", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: "abc", method: "subtract", params: [42, 23] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: "abc",
      result: 19,
    });
  });

  it("number id", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: 1, method: "subtract", params: [42, 23] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: 19,
    });
  });

  it("null id", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", id: null, method: "subtract", params: [42, 23] },
      service,
    );
    expect(result).toEqual({
      jsonrpc: "2.0",
      id: null,
      result: 19,
    });
  });

  it("response id is null when request id undetectable", async () => {
    const result = await processRpc("not a valid request", service);
    expect(result).toMatchObject({
      id: null,
    });
  });
});

describe("spec examples", () => {
  // From spec: rpc call with positional parameters
  it("subtract(42, 23) → 19", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", method: "subtract", params: [42, 23], id: 1 },
      service,
    );
    expect(result).toEqual({ jsonrpc: "2.0", result: 19, id: 1 });
  });

  it("subtract(23, 42) → -19", async () => {
    const result = await processRpc(
      { jsonrpc: "2.0", method: "subtract", params: [23, 42], id: 2 },
      service,
    );
    expect(result).toEqual({ jsonrpc: "2.0", result: -19, id: 2 });
  });

  // From spec: rpc call with named parameters
  it("subtract with named params → 19 regardless of key order", async () => {
    const r1 = await processRpc(
      { jsonrpc: "2.0", method: "subtract", params: { subtrahend: 23, minuend: 42 }, id: 3 },
      service,
    );
    expect(r1).toEqual({ jsonrpc: "2.0", result: 19, id: 3 });

    const r2 = await processRpc(
      { jsonrpc: "2.0", method: "subtract", params: { minuend: 42, subtrahend: 23 }, id: 4 },
      service,
    );
    expect(r2).toEqual({ jsonrpc: "2.0", result: 19, id: 4 });
  });

  // Notification
  it("notification: executes handler and returns no response", async () => {
    const update = vi.fn();
    const result = await processRpc(
      { jsonrpc: "2.0", method: "update", params: [1, 2, 3, 4, 5] },
      { ...service, update },
    );
    expect(result).toBeNull();
    expect(update).toHaveBeenCalledWith(1, 2, 3, 4, 5);
  });

  it("notification: method not found still returns null", async () => {
    const result = await processRpc({ jsonrpc: "2.0", method: "foobar" }, service);
    expect(result).toBeNull();
  });

  // Non-existent method
  it("non-existent method → -32601", async () => {
    const result = await processRpc({ jsonrpc: "2.0", method: "foobar", id: "1" }, service);
    expect(result).toEqual({
      jsonrpc: "2.0",
      error: { code: -32601, message: "Method not found" },
      id: "1",
    });
  });

  // Batch examples from spec Section 7
  it("batch: spec example", async () => {
    const notifyHello = vi.fn();
    const result = await processRpc(
      [
        { jsonrpc: "2.0", method: "sum", params: [1, 2, 4], id: "1" },
        { jsonrpc: "2.0", method: "notify_hello", params: [7] },
        { jsonrpc: "2.0", method: "subtract", params: [42, 23], id: "2" },
        { foo: "boo" },
        { jsonrpc: "2.0", method: "foo.get", params: { name: "myself" }, id: "5" },
        { jsonrpc: "2.0", method: "get_data", id: "9" },
      ],
      { ...service, notify_hello: notifyHello },
    );
    expect(Array.isArray(result)).toBe(true);
    const arr = result as JsonRpcResponse[];
    // Should have 5 responses (notification produces none)
    expect(arr).toHaveLength(5);
    expect(notifyHello).toHaveBeenCalledOnce();
    expect(notifyHello).toHaveBeenCalledWith(7);

    // sum(1,2,4) = 7
    expect(arr.find((r) => r.id === "1")).toEqual({
      jsonrpc: "2.0",
      result: 7,
      id: "1",
    });

    // subtract(42,23) = 19
    expect(arr.find((r) => r.id === "2")).toEqual({
      jsonrpc: "2.0",
      result: 19,
      id: "2",
    });

    // {foo: "boo"} → Invalid Request
    expect(arr.find((r) => r.id === null)).toEqual({
      jsonrpc: "2.0",
      error: { code: -32600, message: "Invalid Request" },
      id: null,
    });

    // foo.get with named params → Method not found (not Invalid Request)
    expect(arr.find((r) => r.id === "5")).toEqual({
      jsonrpc: "2.0",
      error: { code: -32601, message: "Method not found" },
      id: "5",
    });

    // get_data → ["hello", 5]
    expect(arr.find((r) => r.id === "9")).toEqual({
      jsonrpc: "2.0",
      result: ["hello", 5],
      id: "9",
    });
  });

  it("batch: all notifications → executes all and returns no response", async () => {
    const notifySum = vi.fn();
    const notifyHello = vi.fn();
    const result = await processRpc(
      [
        { jsonrpc: "2.0", method: "notify_sum", params: [1, 2, 4] },
        { jsonrpc: "2.0", method: "notify_hello", params: [7] },
      ],
      { ...service, notify_sum: notifySum, notify_hello: notifyHello },
    );
    expect(result).toBeNull();
    expect(notifySum).toHaveBeenCalledWith(1, 2, 4);
    expect(notifyHello).toHaveBeenCalledWith(7);
  });
});
