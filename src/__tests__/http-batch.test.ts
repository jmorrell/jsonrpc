import { describe, it, expect, vi } from "vitest";
import { createRpcHandler } from "../core.js";
import {
  newHttpBatchRpcSession,
  newHttpBatchRpcResponse,
  RpcError,
  RpcProtocolError,
} from "../http-batch.js";
import type { RpcRequestFn } from "../http-batch.js";

// --- Helpers ---

function mockTransport(): { transport: RpcRequestFn; calls: string[] } {
  const calls: string[] = [];
  const transport: RpcRequestFn = vi.fn(async (body: string) => {
    calls.push(body);
    const req = JSON.parse(body);
    if (Array.isArray(req)) {
      const responses = req
        .filter((r: any) => "id" in r)
        .map((r: any) => ({
          jsonrpc: "2.0",
          id: r.id,
          result: `result-${r.method}`,
        }));
      return JSON.stringify(responses);
    }
    return JSON.stringify({
      jsonrpc: "2.0",
      id: req.id,
      result: `result-${req.method}`,
    });
  });
  return { transport, calls };
}

interface MathContract {
  methods: {
    add(params: [number, number]): number;
    sub(params: [number, number]): number;
  };
}

interface AddOnlyContract {
  methods: {
    add(params: [number, number]): number;
  };
}

interface OkFailContract {
  methods: {
    ok(): string;
    fail(): string;
  };
}

interface AbContract {
  methods: {
    a(): string;
    b(): string;
  };
}

const service = createRpcHandler<AddOnlyContract>({
  methods: {
    add: ([a, b]) => a + b,
  },
});

// --- Client batching tests ---

describe("newHttpBatchRpcSession batching", () => {
  it("single call sends single object (not array)", async () => {
    const { transport, calls } = mockTransport();
    const client = newHttpBatchRpcSession<AddOnlyContract>({ transport });
    const result = await client.call("add", [1, 2]);
    expect(result).toBe("result-add");
    expect(calls).toHaveLength(1);
    const sent = JSON.parse(calls[0]);
    expect(Array.isArray(sent)).toBe(false);
    expect(sent).toEqual({ jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] });
  });

  it("two synchronous calls produce one batch request", async () => {
    const { transport, calls } = mockTransport();
    const client = newHttpBatchRpcSession<MathContract>({ transport });
    const [a, b] = await Promise.all([client.call("add", [1, 2]), client.call("sub", [3, 1])]);
    expect(a).toBe("result-add");
    expect(b).toBe("result-sub");
    expect(calls).toHaveLength(1);
    const sent = JSON.parse(calls[0]);
    expect(Array.isArray(sent)).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("two await-separated calls produce two separate requests", async () => {
    const { transport, calls } = mockTransport();
    const client = newHttpBatchRpcSession<MathContract>({ transport });
    await client.call("add", [1, 2]);
    await client.call("sub", [3, 1]);
    expect(calls).toHaveLength(2);
  });

  it("preserves empty array params on the wire", async () => {
    const { transport, calls } = mockTransport();
    interface EchoContract {
      methods: { echo(params: unknown[]): unknown[] };
    }
    const client = newHttpBatchRpcSession<EchoContract>({ transport });
    await client.call("echo", []);
    expect(JSON.parse(calls[0])).toEqual({ jsonrpc: "2.0", id: 1, method: "echo", params: [] });
  });

  it("dispatches correct result to correct promise by ID", async () => {
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const req = JSON.parse(body);
      const responses = [...req].reverse().map((r: any) => ({
        jsonrpc: "2.0",
        id: r.id,
        result: r.params[0] + r.params[1],
      }));
      return JSON.stringify(responses);
    });
    const client = newHttpBatchRpcSession<AddOnlyContract>({ transport });
    const [a, b] = await Promise.all([client.call("add", [1, 2]), client.call("add", [10, 20])]);
    expect(a).toBe(3);
    expect(b).toBe(30);
  });

  it("batch with mixed successes and errors", async () => {
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const req = JSON.parse(body);
      const responses = req.map((r: any) => {
        if (r.method === "fail") {
          return {
            jsonrpc: "2.0",
            id: r.id,
            error: { code: -32000, message: "fail" },
          };
        }
        return { jsonrpc: "2.0", id: r.id, result: "ok" };
      });
      return JSON.stringify(responses);
    });
    const client = newHttpBatchRpcSession<OkFailContract>({ transport });
    const pOk = client.call("ok");
    const pFail = client.call("fail");
    expect(await pOk).toBe("ok");
    await expect(pFail).rejects.toThrow(RpcError);
    await expect(pFail).rejects.toMatchObject({
      code: -32000,
      message: "fail",
    });
  });

  it("transport failure rejects all promises in batch", async () => {
    const transport: RpcRequestFn = vi.fn(async () => {
      throw new Error("network error");
    });
    const client = newHttpBatchRpcSession<AbContract>({ transport });
    const pA = client.call("a");
    const pB = client.call("b");
    await expect(pA).rejects.toThrow("network error");
    await expect(pB).rejects.toThrow("network error");
  });

  it("fewer responses than requests rejects unmatched promises", async () => {
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const req = JSON.parse(body);
      return JSON.stringify([{ jsonrpc: "2.0", id: req[0].id, result: "ok" }]);
    });
    const client = newHttpBatchRpcSession<AbContract>({ transport });
    const pA = client.call("a");
    const pB = client.call("b");
    expect(await pA).toBe("ok");
    await expect(pB).rejects.toThrow();
  });

  it("unrecognized IDs in batch responses are silently ignored", async () => {
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const req = JSON.parse(body);
      return JSON.stringify([
        { jsonrpc: "2.0", id: req[0].id, result: "ok" },
        { jsonrpc: "2.0", id: 99999, result: "ghost" },
        { jsonrpc: "2.0", id: req[1].id, result: "also ok" },
      ]);
    });
    const client = newHttpBatchRpcSession<AbContract>({ transport });
    const [a, b] = await Promise.all([client.call("a"), client.call("b")]);
    expect(a).toBe("ok");
    expect(b).toBe("also ok");
  });

  it("single request with mismatched response ID rejects", async () => {
    const transport: RpcRequestFn = vi.fn(async () => {
      return JSON.stringify({ jsonrpc: "2.0", id: 99999, result: "wrong" });
    });
    const client = newHttpBatchRpcSession<AbContract>({ transport });
    await expect(client.call("a")).rejects.toThrow();
  });

  it("server returns single error object for batch → all reject", async () => {
    const transport: RpcRequestFn = vi.fn(async () => {
      return JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    });
    const client = newHttpBatchRpcSession<AbContract>({ transport });
    const pA = client.call("a");
    const pB = client.call("b");
    await expect(pA).rejects.toThrow(RpcError);
    await expect(pB).rejects.toThrow(RpcError);
  });

  it("decodes valid responses and rejects invalid responses via resultDecoders", async () => {
    interface GetCountContract {
      methods: { getCount(): number };
    }
    let nextResult: unknown = 7;
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const req = JSON.parse(body);
      return JSON.stringify({ jsonrpc: "2.0", id: req.id, result: nextResult });
    });

    const client = newHttpBatchRpcSession<GetCountContract>({
      transport,
      resultDecoders: {
        getCount: (input) =>
          typeof input === "number"
            ? { ok: true, value: input * 2 }
            : { ok: false, message: "Expected number" },
      },
    });
    expect(await client.call("getCount")).toBe(14);

    nextResult = "not-a-number";
    await expect(client.call("getCount")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof RpcProtocolError &&
        err.code === "INVALID_RESPONSE" &&
        err.method === "getCount" &&
        err.message === "Expected number",
    );
  });

  it("isolates a throwing resultDecoder to that call without rejecting batch siblings", async () => {
    const decoderBoom = new Error("decoder threw");
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      const reqs = JSON.parse(body);
      return JSON.stringify(
        reqs.map((r: any) => ({ jsonrpc: "2.0", id: r.id, result: `ok-${r.method}` })),
      );
    });

    const client = newHttpBatchRpcSession<AbContract>({
      transport,
      resultDecoders: {
        a: () => {
          throw decoderBoom;
        },
      },
    });

    const [rA, rB] = await Promise.allSettled([client.call("a"), client.call("b")]);
    expect(rA.status).toBe("rejected");
    if (rA.status === "rejected") {
      expect(rA.reason).toBeInstanceOf(RpcProtocolError);
      expect(rA.reason).toMatchObject({
        code: "INVALID_RESPONSE",
        method: "a",
        message: "decoder threw",
        cause: decoderBoom,
      });
    }
    expect(rB).toEqual({ status: "fulfilled", value: "ok-b" });
  });

  it("rejects non-function resultDecoders at construction time", () => {
    const { transport } = mockTransport();
    expect(() =>
      newHttpBatchRpcSession<AbContract>({
        transport,
        resultDecoders: { a: "not-a-fn" as any },
      }),
    ).toThrow(/must be a function/);
  });
});

// --- Client notification tests ---

describe("newHttpBatchRpcSession notifications", () => {
  it("sends a single notification without id and handles 204 empty response", async () => {
    const events: string[] = [];
    const sentBodies: string[] = [];
    interface LogContract {
      notifications: { log(params: { msg: string }): void };
    }
    const handler = createRpcHandler<LogContract>({
      notifications: {
        log: ({ msg }) => {
          events.push(msg);
        },
      },
    });
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      sentBodies.push(body);
      const res = await newHttpBatchRpcResponse(
        new Request("http://localhost/rpc", { method: "POST", body }),
        handler,
      );
      expect(res.status).toBe(204);
      return res.text();
    });

    const client = newHttpBatchRpcSession<LogContract>({ transport });
    const ret = client.notify("log", { msg: "hello" });
    expect(ret).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sentBodies).toHaveLength(1);
    const parsed = JSON.parse(sentBodies[0]);
    expect(Array.isArray(parsed)).toBe(false);
    expect(parsed).toEqual({ jsonrpc: "2.0", method: "log", params: { msg: "hello" } });
    expect("id" in parsed).toBe(false);
    expect(events).toEqual(["hello"]);
  });

  it("batches multiple notifications in the same tick and accepts empty 204", async () => {
    const events: string[] = [];
    const sentBodies: string[] = [];
    interface LogContract {
      notifications: { log(params: { msg: string }): void };
    }
    const handler = createRpcHandler<LogContract>({
      notifications: {
        log: ({ msg }) => {
          events.push(msg);
        },
      },
    });
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      sentBodies.push(body);
      const res = await newHttpBatchRpcResponse(
        new Request("http://localhost/rpc", { method: "POST", body }),
        handler,
      );
      expect(res.status).toBe(204);
      return res.text();
    });

    const client = newHttpBatchRpcSession<LogContract>({ transport });
    client.notify("log", { msg: "first" });
    client.notify("log", { msg: "second" });

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sentBodies).toHaveLength(1);
    expect(JSON.parse(sentBodies[0])).toEqual([
      { jsonrpc: "2.0", method: "log", params: { msg: "first" } },
      { jsonrpc: "2.0", method: "log", params: { msg: "second" } },
    ]);
    expect(events).toEqual(["first", "second"]);
  });

  it("batches notifications alongside normal requests and resolves requests cleanly", async () => {
    const events: string[] = [];
    const sentBodies: string[] = [];
    interface MixedContract {
      methods: { add(params: [number, number]): number };
      notifications: { log(params: { msg: string }): void };
    }
    const handler = createRpcHandler<MixedContract>({
      methods: { add: ([a, b]) => a + b },
      notifications: {
        log: ({ msg }) => {
          events.push(msg);
        },
      },
    });
    const transport: RpcRequestFn = vi.fn(async (body: string) => {
      sentBodies.push(body);
      const res = await newHttpBatchRpcResponse(
        new Request("http://localhost/rpc", { method: "POST", body }),
        handler,
      );
      expect(res.status).toBe(200);
      return res.text();
    });

    const client = newHttpBatchRpcSession<MixedContract>({ transport });
    client.notify("log", { msg: "before" });
    const sumPromise = client.call("add", [2, 3]);
    client.notify("log", { msg: "after" });

    expect(await sumPromise).toBe(5);
    expect(sentBodies).toHaveLength(1);
    expect(JSON.parse(sentBodies[0])).toEqual([
      { jsonrpc: "2.0", method: "log", params: { msg: "before" } },
      { jsonrpc: "2.0", id: 1, method: "add", params: [2, 3] },
      { jsonrpc: "2.0", method: "log", params: { msg: "after" } },
    ]);
    expect(events).toEqual(["before", "after"]);
  });

  it("does not produce unhandled rejections when a notification-only transport fails", async () => {
    const transport: RpcRequestFn = vi.fn(async () => {
      throw new Error("network down");
    });
    interface PingContract {
      notifications: { ping(): void };
    }
    const client = newHttpBatchRpcSession<PingContract>({ transport });

    expect(() => client.notify("ping")).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

// --- Symbol.dispose tests ---

describe("newHttpBatchRpcSession Symbol.dispose", () => {
  it("has Symbol.dispose property and can be called without throwing", () => {
    const { transport } = mockTransport();
    const client = newHttpBatchRpcSession<AddOnlyContract>({ transport });

    expect(typeof client[Symbol.dispose]).toBe("function");
    expect(() => {
      client[Symbol.dispose]();
    }).not.toThrow();
  });
});

// --- Server HTTP handler tests ---

describe("newHttpBatchRpcResponse", () => {
  it("returns 405 for non-POST requests", async () => {
    const req = new Request("http://localhost/rpc", { method: "GET" });
    const res = await newHttpBatchRpcResponse(req, service);
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
  });

  it("returns Parse error for invalid JSON", async () => {
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: "not json{",
    });
    const res = await newHttpBatchRpcResponse(req, service);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  });

  it("returns correct Content-Type header", async () => {
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "add", params: [1, 2] }),
    });
    const res = await newHttpBatchRpcResponse(req, service);
    expect(res.headers.get("Content-Type")).toBe("application/json");
  });

  it("executes notification and returns 204", async () => {
    const fn = vi.fn();
    interface C {
      notifications: { doStuff(params: { ok: boolean }): void };
    }
    const handler = createRpcHandler<C>({ notifications: { doStuff: fn } });
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", method: "doStuff", params: { ok: true } }),
    });
    const res = await newHttpBatchRpcResponse(req, handler);
    expect(res.status).toBe(204);
    expect(fn).toHaveBeenCalledOnce();
    expect(fn).toHaveBeenCalledWith({ ok: true });
  });

  it("returns 200 with JSON body for named params request", async () => {
    interface C {
      methods: { greet(params: { name: string }): string };
    }
    const handler = createRpcHandler<C>({
      methods: { greet: ({ name }) => `Hello, ${name}!` },
    });
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "greet",
        params: { name: "Ada" },
      }),
    });
    const res = await newHttpBatchRpcResponse(req, handler);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ jsonrpc: "2.0", id: 1, result: "Hello, Ada!" });
  });

  it("returns 200 with JSON body for normal request", async () => {
    const req = new Request("http://localhost/rpc", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "add",
        params: [3, 4],
      }),
    });
    const res = await newHttpBatchRpcResponse(req, service);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({ jsonrpc: "2.0", id: 1, result: 7 });
  });
});

describe("HTTP error explanations", () => {
  it("preserves the server's upload limit explanation for every call in a rejected batch", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        Response.json(
          { error: "Request body exceeds the upload limit", maxBytes: 2097152 },
          { status: 413 },
        ),
      );
    using client = newHttpBatchRpcSession<AddOnlyContract>("https://example.com/jsonrpc");
    try {
      const results = await Promise.allSettled([
        client.call("add", [1, 2]),
        client.call("add", [3, 4]),
      ]);
      expect(results).toEqual([
        {
          status: "rejected",
          reason: expect.objectContaining({
            code: 413,
            message: "Request body exceeds the upload limit",
          }),
        },
        {
          status: "rejected",
          reason: expect.objectContaining({
            code: 413,
            message: "Request body exceeds the upload limit",
          }),
        },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([
    ["text/html", '{"error":"private proxy diagnostic"}'],
    ["application/json", "not JSON"],
    ["application/json", '{"error":{"stack":"private"}}'],
    ["application/json", '{"error":"   "}'],
  ])("uses a nonempty status fallback for unusable %s responses", async (contentType, body) => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(body, { status: 503, headers: { "Content-Type": contentType } }),
      );
    using client = newHttpBatchRpcSession<AddOnlyContract>("https://example.com/jsonrpc");
    try {
      await expect(client.call("add", [1, 2])).rejects.toMatchObject({
        code: 503,
        message: "Request failed (HTTP 503).",
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe("public handler errors", () => {
  it("serializes batch failures without losing diagnostics or changing protocol errors", async () => {
    const unexpected = Object.assign(new Error("private database detail"), { data: "private" });
    const onError = vi.fn();
    interface ErrorContract {
      methods: {
        expected(): never;
        unexpected(): never;
        nonError(): never;
        success(): number;
      };
    }
    const handler = createRpcHandler<ErrorContract>({
      methods: {
        expected: () => {
          throw new RpcError("Choose another name", -32009, { field: "name" });
        },
        unexpected: () => {
          throw unexpected;
        },
        nonError: () => {
          throw "private thrown string";
        },
        success: () => 42,
      },
    });
    const response = await newHttpBatchRpcResponse(
      new Request("https://example.com/rpc", {
        method: "POST",
        body: JSON.stringify(
          ["expected", "unexpected", "nonError", "success", "missing"].map((m, id) => ({
            jsonrpc: "2.0",
            id,
            method: m,
          })),
        ),
      }),
      handler,
      {
        onError,
        serializeError(error, methodName) {
          if (error instanceof RpcError)
            return { code: error.code, message: error.message, data: error.data };
          return { code: -32603, message: `Could not complete ${methodName}. Check its result.` };
        },
      },
    );
    expect(await response.json()).toEqual([
      {
        jsonrpc: "2.0",
        id: 0,
        error: { code: -32009, message: "Choose another name", data: { field: "name" } },
      },
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32603, message: "Could not complete unexpected. Check its result." },
      },
      {
        jsonrpc: "2.0",
        id: 2,
        error: { code: -32603, message: "Could not complete nonError. Check its result." },
      },
      { jsonrpc: "2.0", id: 3, result: 42 },
      { jsonrpc: "2.0", id: 4, error: { code: -32601, message: "Method not found" } },
    ]);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "HANDLER_ERROR", cause: unexpected }),
    );
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "HANDLER_ERROR", cause: "private thrown string" }),
    );
  });
});
