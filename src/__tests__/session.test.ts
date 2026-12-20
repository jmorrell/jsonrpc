import { describe, it, expect, vi } from "vitest";
import { createRpcHandler } from "../core.js";
import { RpcSession, RpcError, RpcProtocolError } from "../session.js";
import type { RpcTransport } from "../session.js";

function createLinkedTransports(): [RpcTransport, RpcTransport] {
  let messageHandlerA: ((message: string) => void) | null = null;
  let messageHandlerB: ((message: string) => void) | null = null;
  let closeHandlerA: ((reason?: Error) => void) | null = null;
  let closeHandlerB: ((reason?: Error) => void) | null = null;
  let closed = false;

  const transportA: RpcTransport = {
    send(message: string) {
      if (closed) throw new Error("Transport is closed");
      messageHandlerB?.(message);
    },
    onMessage(handler) {
      messageHandlerA = handler;
    },
    onClose(handler) {
      closeHandlerA = handler;
    },
    close() {
      if (closed) return;
      closed = true;
      const reason = new Error("Connection closed");
      closeHandlerA?.(reason);
      closeHandlerB?.(reason);
    },
  };

  const transportB: RpcTransport = {
    send(message: string) {
      if (closed) throw new Error("Transport is closed");
      messageHandlerA?.(message);
    },
    onMessage(handler) {
      messageHandlerB = handler;
    },
    onClose(handler) {
      closeHandlerB = handler;
    },
    close() {
      if (closed) return;
      closed = true;
      const reason = new Error("Connection closed");
      closeHandlerA?.(reason);
      closeHandlerB?.(reason);
    },
  };

  return [transportA, transportB];
}

// Shared test contracts
interface AddContract {
  methods: { add(params: [number, number]): number };
}
interface MultiplyContract {
  methods: { multiply(params: [number, number]): number };
}
interface GreetContract {
  methods: { greet(params: { name: string }): string };
}
interface ToUpperContract {
  methods: { toUpperCase(params: { text: string }): string };
}
interface EchoStrContract {
  methods: { echo(params: { value: string }): string };
}
interface EchoNumContract {
  methods: { echo(params: [number]): number };
}
interface SlowContract {
  methods: { slowMethod(): string };
}
interface BiPeerAContract {
  methods: {
    add(params: [number, number]): number;
    multiply(params: [number, number]): number;
  };
}
interface BiPeerBContract {
  methods: {
    greet(params: { name: string }): string;
    getLocale(): string;
  };
}

describe("Initiator calls method on acceptor", () => {
  it("initiator calls method and gets result", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<AddContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<AddContract>({ methods: { add: ([a, b]) => Promise.resolve(a + b) } }),
      { role: "acceptor" },
    );

    expect(await sessionA.call("add", [2, 3])).toBe(5);

    sessionA.close();
    sessionB.close();
  });

  it("initiator receives correct result from acceptor", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<GreetContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<GreetContract>({ methods: { greet: ({ name }) => `Hello, ${name}!` } }),
      { role: "acceptor" },
    );

    expect(await sessionA.call("greet", { name: "Alice" })).toBe("Hello, Alice!");

    sessionA.close();
    sessionB.close();
  });
});

describe("Acceptor calls method on initiator", () => {
  it("acceptor calls method and gets result", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(
      transportA,
      createRpcHandler<MultiplyContract>({ methods: { multiply: ([a, b]) => a * b } }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<MultiplyContract>(transportB, undefined, { role: "acceptor" });

    expect(await sessionB.call("multiply", [3, 4])).toBe(12);

    sessionA.close();
    sessionB.close();
  });

  it("acceptor receives correct result from initiator", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(
      transportA,
      createRpcHandler<ToUpperContract>({
        methods: { toUpperCase: ({ text }) => text.toUpperCase() },
      }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<ToUpperContract>(transportB, undefined, { role: "acceptor" });

    expect(await sessionB.call("toUpperCase", { text: "hello" })).toBe("HELLO");

    sessionA.close();
    sessionB.close();
  });
});

describe("Simultaneous calls without ID collision", () => {
  it("initiator uses positive IDs, acceptor uses negative IDs", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpyA = vi.spyOn(transportA, "send");
    const sendSpyB = vi.spyOn(transportB, "send");

    const sessionA = new RpcSession<MultiplyContract>(
      transportA,
      createRpcHandler<AddContract>({ methods: { add: ([a, b]) => a + b } }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<AddContract>(
      transportB,
      createRpcHandler<MultiplyContract>({ methods: { multiply: ([a, b]) => a * b } }),
      { role: "acceptor" },
    );

    await Promise.all([
      sessionA.call("multiply", [1, 2]),
      sessionA.call("multiply", [3, 4]),
      sessionA.call("multiply", [5, 6]),
      sessionB.call("add", [2, 3]),
      sessionB.call("add", [4, 5]),
      sessionB.call("add", [6, 7]),
    ]);

    const initiatorRequestIds = sendSpyA.mock.calls
      .map(([msg]) => JSON.parse(msg))
      .filter((p) => p.method)
      .map((p) => p.id as number);
    const acceptorRequestIds = sendSpyB.mock.calls
      .map(([msg]) => JSON.parse(msg))
      .filter((p) => p.method)
      .map((p) => p.id as number);

    expect(initiatorRequestIds.every((id) => id > 0)).toBe(true);
    expect(acceptorRequestIds.every((id) => id < 0)).toBe(true);
    expect(new Set(initiatorRequestIds).size).toBe(initiatorRequestIds.length);
    expect(new Set(acceptorRequestIds).size).toBe(acceptorRequestIds.length);
    const allIds = [...initiatorRequestIds, ...acceptorRequestIds];
    expect(new Set(allIds).size).toBe(allIds.length);

    sessionA.close();
    sessionB.close();
  });

  it("no ID collisions when both sides call simultaneously", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpyA = vi.spyOn(transportA, "send");
    const sendSpyB = vi.spyOn(transportB, "send");

    const sessionA = new RpcSession<MultiplyContract>(
      transportA,
      createRpcHandler<AddContract>({ methods: { add: ([a, b]) => a + b } }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<AddContract>(
      transportB,
      createRpcHandler<MultiplyContract>({ methods: { multiply: ([a, b]) => a * b } }),
      { role: "acceptor" },
    );

    const calls = [];
    for (let i = 0; i < 5; i++) {
      calls.push(sessionA.call("multiply", [1000 + i, 1]));
      calls.push(sessionB.call("add", [2000 + i, 0]));
    }
    await Promise.all(calls);

    const wireIds = [...sendSpyA.mock.calls, ...sendSpyB.mock.calls]
      .map(([msg]) => JSON.parse(msg))
      .filter((p) => p.method)
      .map((p) => p.id);

    expect(new Set(wireIds).size).toBe(wireIds.length);
    expect(wireIds.length).toBe(10);
  });
});

describe("Void-returning methods", () => {
  it("void method resolves to null", async () => {
    const [transportA, transportB] = createLinkedTransports();
    let sideEffectRan = false;
    interface VoidContract {
      methods: { sideEffect(): void };
    }

    const sessionA = new RpcSession<VoidContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<VoidContract>({
        methods: {
          sideEffect: () => {
            sideEffectRan = true;
          },
        },
      }),
      { role: "acceptor" },
    );

    const result = await sessionA.call("sideEffect");
    expect(sideEffectRan).toBe(true);
    expect(result).toBe(null);

    sessionA.close();
    sessionB.close();
  });

  it("Promise<void> resolves even without explicit return", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface WorkContract {
      methods: { doWork(): Promise<void> };
    }
    const sessionA = new RpcSession<WorkContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<WorkContract>({ methods: { doWork: async () => {} } }),
      { role: "acceptor" },
    );

    expect(await sessionA.call("doWork")).toBe(null);

    sessionA.close();
    sessionB.close();
  });
});

describe("Remote method that throws", () => {
  it("thrown error returns RpcError with code, message, data", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface ThrowContract {
      methods: { throwWithData(): never };
    }
    const sessionA = new RpcSession<ThrowContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<ThrowContract>({
        methods: {
          throwWithData: () => {
            throw Object.assign(new Error("Something went wrong"), {
              code: -32000,
              data: { details: "extra info" },
            });
          },
        },
      }),
      { role: "acceptor" },
    );

    try {
      await sessionA.call("throwWithData");
      expect.fail("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(RpcError);
      expect((err as RpcError).message).toBe("Something went wrong");
      expect((err as RpcError).code).toBe(-32000);
      expect((err as RpcError).data).toEqual({ details: "extra info" });
    }

    sessionA.close();
    sessionB.close();
  });

  it("thrown error without code property uses -32000", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface ThrowContract {
      methods: {
        throwSimple(): never;
        throwNoCode(): never;
      };
    }
    const sessionA = new RpcSession<ThrowContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<ThrowContract>({
        methods: {
          throwSimple: () => {
            throw new Error("Something broke");
          },
          throwNoCode: () => {
            throw new Error("Basic error");
          },
        },
      }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("throwSimple")).rejects.toMatchObject({ code: -32000 });
    await expect(sessionA.call("throwNoCode")).rejects.toMatchObject({ code: -32000 });

    sessionA.close();
    sessionB.close();
  });
});

describe("Method not found", () => {
  it("calling non-existent method rejects with -32601", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface ClientView {
      methods: { nonExistentMethod(): void };
    }
    interface ServerView {
      methods: { existingMethod(): string };
    }
    const sessionA = new RpcSession<ClientView>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<ServerView>({ methods: { existingMethod: () => "exists" } }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("nonExistentMethod")).rejects.toMatchObject({
      code: -32601,
      message: "Method not found",
    });

    sessionA.close();
    sessionB.close();
  });

  it("calling method on side without handler rejects with -32601", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface AnyContract {
      methods: { anyMethod(): void };
    }
    const sessionA = new RpcSession<AnyContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    await expect(sessionA.call("anyMethod")).rejects.toMatchObject({ code: -32601 });

    sessionA.close();
    sessionB.close();
  });
});

describe("Messages sent individually", () => {
  it("each call sends exactly one message", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpy = vi.spyOn(transportB, "send");
    interface ValueContract {
      methods: { getValue(): number };
    }

    const sessionA = new RpcSession<ValueContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<ValueContract>({ methods: { getValue: () => 42 } }),
      { role: "acceptor" },
    );

    sendSpy.mockClear();
    await sessionA.call("getValue");
    expect(sendSpy).toHaveBeenCalledTimes(1);

    sessionA.close();
    sessionB.close();
  });

  it("multiple calls send multiple messages immediately", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpy = vi.spyOn(transportA, "send");

    const sessionA = new RpcSession<EchoNumContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoNumContract>({ methods: { echo: ([v]) => v } }),
      { role: "acceptor" },
    );

    sendSpy.mockClear();
    const call1 = sessionA.call("echo", [1]);
    const call2 = sessionA.call("echo", [2]);
    const call3 = sessionA.call("echo", [3]);

    expect(sendSpy).toHaveBeenCalledTimes(3);
    await Promise.all([call1, call2, call3]);

    sessionA.close();
    sessionB.close();
  });
});

describe("session lifecycle", () => {
  it("when transport closes, pending outgoing calls reject with close reason", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<SlowContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<SlowContract>({ methods: { slowMethod: () => new Promise(() => {}) } }),
      { role: "acceptor" },
    );

    const callPromise = sessionA.call("slowMethod");
    await new Promise((resolve) => setTimeout(resolve, 10));
    transportB.close();

    await expect(callPromise).rejects.toThrow("Connection closed");

    sessionA.close();
    sessionB.close();
  });

  it("session.close() rejects pending calls and calls transport.close()", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<SlowContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<SlowContract>({ methods: { slowMethod: () => new Promise(() => {}) } }),
      { role: "acceptor" },
    );

    const transportCloseSpy = vi.spyOn(transportA, "close");
    const callPromise = sessionA.call("slowMethod");
    await new Promise((resolve) => setTimeout(resolve, 10));

    sessionA.close();
    await expect(callPromise).rejects.toThrow("Session closed");
    expect(transportCloseSpy).toHaveBeenCalled();

    sessionB.close();
  });

  it("calling session.call() after close rejects immediately", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface SomeContract {
      methods: { someMethod(): void };
    }
    const sessionA = new RpcSession<SomeContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    sessionA.close();
    await expect(sessionA.call("someMethod")).rejects.toThrow("Session is closed");

    sessionB.close();
  });

  it("transport close during async service method execution doesn't crash", async () => {
    const [transportA, transportB] = createLinkedTransports();
    let methodStarted = false;
    let methodCompleted = false;
    const errors: RpcProtocolError[] = [];
    interface SlowAsyncContract {
      methods: { slowAsyncMethod(): Promise<string> };
    }

    const sessionA = new RpcSession<SlowAsyncContract>(transportA, undefined, {
      role: "initiator",
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<SlowAsyncContract>({
        methods: {
          slowAsyncMethod: () =>
            new Promise((resolve) => {
              methodStarted = true;
              setTimeout(() => {
                methodCompleted = true;
                resolve("done");
              }, 100);
            }),
        },
      }),
      { role: "acceptor", onError: (err) => errors.push(err) },
    );

    const callPromise = sessionA.call("slowAsyncMethod");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(methodStarted).toBe(true);

    transportB.close();
    await expect(callPromise).rejects.toThrow("Connection closed");

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(methodCompleted).toBe(true);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(RpcProtocolError);
    expect(errors[0].code).toBe("SEND_FAILED");
    expect(errors[0].cause).toBeInstanceOf(Error);

    sessionA.close();
    sessionB.close();
  });

  it("multiple pending calls all reject when transport closes", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<SlowContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<SlowContract>({ methods: { slowMethod: () => new Promise(() => {}) } }),
      { role: "acceptor" },
    );

    const call1 = sessionA.call("slowMethod");
    const call2 = sessionA.call("slowMethod");
    const call3 = sessionA.call("slowMethod");

    await new Promise((resolve) => setTimeout(resolve, 10));
    transportB.close();

    const results = await Promise.allSettled([call1, call2, call3]);
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect((result.reason as Error).message).toContain("Connection closed");
      }
    }

    sessionA.close();
    sessionB.close();
  });

  it("calling session.close() multiple times is safe", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface AnyContract {
      methods: { anyMethod(): void };
    }
    const sessionA = new RpcSession<AnyContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    sessionA.close();
    sessionA.close();
    sessionA.close();

    await expect(sessionA.call("anyMethod")).rejects.toThrow("Session is closed");

    sessionB.close();
  });
});

describe("session error resilience", () => {
  it("malformed JSON is logged via onError and session continues", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    transportB.send("not json{");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("PARSE_ERROR");
    expect(errors[0].cause).toBeInstanceOf(SyntaxError);
    expect(await sessionA.call("echo", { value: "test" })).toBe("test");

    sessionA.close();
    sessionB.close();
  });

  it("response with unknown ID is logged via onError and session continues", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    transportB.send(JSON.stringify({ jsonrpc: "2.0", id: 99999, result: "ghost" }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("UNKNOWN_RESPONSE_ID");
    expect(await sessionA.call("echo", { value: "test" })).toBe("test");

    sessionA.close();
    sessionB.close();
  });

  it("unroutable message is logged via onError and session continues", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    transportB.send(JSON.stringify({ jsonrpc: "2.0", data: "something" }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("UNROUTABLE_MESSAGE");
    expect(await sessionA.call("echo", { value: "test" })).toBe("test");

    sessionA.close();
    sessionB.close();
  });

  it("transport.send() throwing rejects only that specific call, not the whole session", async () => {
    let sendCount = 0;
    let messageHandlerA: ((message: string) => void) | null = null;
    let messageHandlerB: ((message: string) => void) | null = null;
    let closeHandlerA: ((reason?: Error) => void) | null = null;
    let closeHandlerB: ((reason?: Error) => void) | null = null;

    const transportA: RpcTransport = {
      send(message: string) {
        sendCount++;
        if (sendCount === 1) throw new Error("Send failed on first call");
        messageHandlerB?.(message);
      },
      onMessage(h) {
        messageHandlerA = h;
      },
      onClose(h) {
        closeHandlerA = h;
      },
      close() {
        closeHandlerA?.();
      },
    };
    const transportB: RpcTransport = {
      send(message: string) {
        messageHandlerA?.(message);
      },
      onMessage(h) {
        messageHandlerB = h;
      },
      onClose(h) {
        closeHandlerB = h;
      },
      close() {
        closeHandlerB?.();
      },
    };

    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("echo", { value: "first" })).rejects.toThrow(
      "Send failed on first call",
    );
    expect(await sessionA.call("echo", { value: "second" })).toBe("second");
    expect(await sessionA.call("echo", { value: "third" })).toBe("third");

    sessionA.close();
    sessionB.close();
  });

  it("executes incoming notification without sending a response", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const receivedArgs: unknown[] = [];
    const sentByA = vi.spyOn(transportA, "send");
    interface TestEventContract {
      notifications: { testMethod(params?: { event: string }): void };
    }

    const sessionA = new RpcSession(
      transportA,
      createRpcHandler<TestEventContract>({
        notifications: {
          testMethod: (payload) => {
            receivedArgs.push(payload);
          },
        },
      }),
      { role: "initiator", onError: (err) => errors.push(err) },
    );
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    transportB.send(
      JSON.stringify({ jsonrpc: "2.0", method: "testMethod", params: { event: "ready" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(receivedArgs).toEqual([{ event: "ready" }]);
    expect(sentByA).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);

    sessionA.close();
    sessionB.close();
  });

  it("reports HANDLER_ERROR via onError and sends no response when notification handler throws", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sentByA = vi.spyOn(transportA, "send");
    const boom = new Error("notif failed");
    interface FailNotifyContract {
      notifications: { failNotify(): void };
    }

    const sessionA = new RpcSession(
      transportA,
      createRpcHandler<FailNotifyContract>({
        notifications: {
          failNotify: () => {
            throw boom;
          },
        },
      }),
      { role: "initiator", onError: (err) => errors.push(err) },
    );
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    transportB.send(JSON.stringify({ jsonrpc: "2.0", method: "failNotify" }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sentByA).not.toHaveBeenCalled();
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("HANDLER_ERROR");
    expect(errors[0].cause).toBe(boom);

    sessionA.close();
    sessionB.close();
  });

  it("non-object JSON is logged via onError with INVALID_MESSAGE code", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    transportB.send(JSON.stringify("just a string"));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("INVALID_MESSAGE");
    expect(await sessionA.call("echo", { value: "ok" })).toBe("ok");

    sessionA.close();
    sessionB.close();
  });

  it("rejects a matched invalid response before reporting it and keeps the session usable", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const diagnosticFailure = new Error("Diagnostic callback failed");

    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError(err) {
        errors.push(err);
        throw diagnosticFailure;
      },
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({
        methods: {
          echo: ({ value }) => (value === "pending" ? new Promise(() => {}) : value),
        },
      }),
      { role: "acceptor" },
    );

    const send = vi.spyOn(transportA, "send");
    const pending = sessionA.call("echo", { value: "pending" });
    const request = JSON.parse(send.mock.calls[0][0]);

    expect(() => transportB.send(JSON.stringify({ id: request.id, result: "bad" }))).toThrow(
      diagnosticFailure,
    );

    await expect(pending).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      message: "Received invalid JSON-RPC response",
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("INVALID_RESPONSE");
    await expect(sessionA.call("echo", { value: "ok" })).resolves.toBe("ok");

    sessionA.close();
    sessionB.close();
  });

  it("rejects and reports INVALID_RESPONSE when resultDecoders fails", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    interface CheckedContract {
      methods: { checked(): number };
    }

    const sessionA = new RpcSession<CheckedContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
      resultDecoders: {
        checked: (input) =>
          typeof input === "number"
            ? { ok: true, value: input }
            : { ok: false, message: "Expected number" },
      },
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<CheckedContract>({
        methods: { checked: () => "wrong" as unknown as number },
      }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("checked")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      method: "checked",
      message: "Expected number",
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("INVALID_RESPONSE");
    expect(errors[0].method).toBe("checked");

    sessionA.close();
    sessionB.close();
  });

  it("rejects and reports INVALID_RESPONSE when a resultDecoder throws without hanging the session", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const boom = new Error("result decoder boom");
    interface PairContract {
      methods: { bad(): number; ok(): string };
    }

    const sessionA = new RpcSession<PairContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
      resultDecoders: {
        bad: () => {
          throw boom;
        },
      },
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<PairContract>({
        methods: { bad: () => 1, ok: () => "still works" },
      }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("bad")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      method: "bad",
      message: "result decoder boom",
      cause: boom,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("INVALID_RESPONSE");
    expect(errors[0].cause).toBe(boom);
    expect(await sessionA.call("ok")).toBe("still works");

    sessionA.close();
    sessionB.close();
  });

  it("returns an RPC error instead of hanging when incoming middleware or param decoder throws", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const serverErrors: RpcProtocolError[] = [];
    interface GuardedContract {
      methods: {
        echo(params: { value: string }): string;
        guarded(): string;
      };
    }

    const sessionA = new RpcSession<GuardedContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<GuardedContract>(
        {
          methods: {
            echo: ({ value }) => value,
            guarded: () => "secret",
          },
        },
        {
          decoders: {
            echo: () => {
              throw new RpcError("Forbidden by decoder", -32002);
            },
          },
        },
      ),
      {
        role: "acceptor",
        onError: (err) => serverErrors.push(err),
        middleware: async (ctx, next) => {
          if (ctx.kind === "request" && ctx.method === "guarded") {
            throw new RpcError("Unauthorized", -32001);
          }
          return next();
        },
      },
    );

    await expect(sessionA.call("echo", { value: "hi" })).rejects.toMatchObject({
      code: -32002,
      message: "Forbidden by decoder",
    });
    await expect(sessionA.call("guarded")).rejects.toMatchObject({
      code: -32001,
      message: "Unauthorized",
    });
    expect(serverErrors).toHaveLength(2);
    expect(serverErrors[0].code).toBe("HANDLER_ERROR");
    expect(serverErrors[1].code).toBe("HANDLER_ERROR");

    sessionA.close();
    sessionB.close();
  });

  it("response with null ID is logged with NULL_RESPONSE_ID code", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    const sessionA = new RpcSession(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    transportB.send(JSON.stringify({ jsonrpc: "2.0", id: null, result: "orphan" }));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("NULL_RESPONSE_ID");

    sessionA.close();
    sessionB.close();
  });

  it("multiple errors in sequence don't crash session", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const errorLog: RpcProtocolError[] = [];
    const sessionA = new RpcSession<EchoStrContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errorLog.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<EchoStrContract>({ methods: { echo: ({ value }) => value } }),
      { role: "acceptor" },
    );

    transportB.send("not json{");
    transportB.send(JSON.stringify({ jsonrpc: "2.0", id: 88888, result: "unknown" }));
    transportB.send(JSON.stringify({ jsonrpc: "2.0", bogus: "field" }));
    transportB.send(JSON.stringify("not an object"));

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(errorLog).toHaveLength(4);
    const codes = errorLog.map((e) => e.code);
    expect(codes).toContain("PARSE_ERROR");
    expect(codes).toContain("UNKNOWN_RESPONSE_ID");
    expect(codes).toContain("UNROUTABLE_MESSAGE");
    expect(codes).toContain("INVALID_MESSAGE");

    expect(await sessionA.call("echo", { value: "recovery1" })).toBe("recovery1");
    expect(await sessionA.call("echo", { value: "recovery2" })).toBe("recovery2");
    expect(await sessionA.call("echo", { value: "recovery3" })).toBe("recovery3");

    sessionA.close();
    sessionB.close();
  });
});

describe("Bidirectional RPC", () => {
  it("both sides call each other's methods", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<BiPeerBContract>(
      transportA,
      createRpcHandler<BiPeerAContract>({
        methods: { add: ([a, b]) => a + b, multiply: ([a, b]) => a * b },
      }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<BiPeerAContract>(
      transportB,
      createRpcHandler<BiPeerBContract>({
        methods: { greet: ({ name }) => `Hello, ${name}!`, getLocale: () => "en-US" },
      }),
      { role: "acceptor" },
    );

    expect(await sessionA.call("greet", { name: "world" })).toBe("Hello, world!");
    expect(await sessionA.call("getLocale")).toBe("en-US");
    expect(await sessionB.call("add", [3, 4])).toBe(7);
    expect(await sessionB.call("multiply", [5, 6])).toBe(30);

    sessionA.close();
  });

  it("both sides call each other concurrently", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession<BiPeerBContract>(
      transportA,
      createRpcHandler<BiPeerAContract>({
        methods: { add: ([a, b]) => a + b, multiply: ([a, b]) => a * b },
      }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<BiPeerAContract>(
      transportB,
      createRpcHandler<BiPeerBContract>({
        methods: { greet: ({ name }) => `Hello, ${name}!`, getLocale: () => "en-US" },
      }),
      { role: "acceptor" },
    );

    const [greeting, locale, sum, product] = await Promise.all([
      sessionA.call("greet", { name: "world" }),
      sessionA.call("getLocale"),
      sessionB.call("add", [10, 20]),
      sessionB.call("multiply", [3, 7]),
    ]);

    expect(greeting).toBe("Hello, world!");
    expect(locale).toBe("en-US");
    expect(sum).toBe(30);
    expect(product).toBe(21);

    sessionA.close();
  });

  it("server method calls back to client using handler factory without TDZ", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface ClientContract {
      methods: { getMultiplier(): number };
    }
    interface ServerContract {
      methods: { computeWithClientMultiplier(params: [number, number]): Promise<number> };
    }

    const sessionA = new RpcSession<ServerContract>(
      transportA,
      createRpcHandler<ClientContract>({ methods: { getMultiplier: () => 10 } }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<ClientContract>(
      transportB,
      (session) =>
        createRpcHandler<ServerContract>({
          methods: {
            computeWithClientMultiplier: async ([a, b]) => {
              const multiplier = await session.call("getMultiplier");
              return (a + b) * multiplier;
            },
          },
        }),
      { role: "acceptor" },
    );

    expect(await sessionA.call("computeWithClientMultiplier", [3, 4])).toBe(70);

    sessionA.close();
    sessionB.close();
  });

  it("errors propagate correctly in both directions", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface FailAContract {
      methods: { failA(): never };
    }
    interface FailBContract {
      methods: { failB(): never };
    }
    const sessionA = new RpcSession<FailBContract>(
      transportA,
      createRpcHandler<FailAContract>({
        methods: {
          failA: () => {
            throw Object.assign(new Error("Error from A"), { code: -32001 });
          },
        },
      }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<FailAContract>(
      transportB,
      createRpcHandler<FailBContract>({
        methods: {
          failB: () => {
            throw Object.assign(new Error("Error from B"), { code: -32002 });
          },
        },
      }),
      { role: "acceptor" },
    );

    await expect(sessionA.call("failB")).rejects.toMatchObject({
      code: -32002,
      message: "Error from B",
    });
    await expect(sessionB.call("failA")).rejects.toMatchObject({
      code: -32001,
      message: "Error from A",
    });

    sessionA.close();
  });

  it("close rejects pending calls on both sides", async () => {
    const [transportA, transportB] = createLinkedTransports();
    interface SlowBoth {
      methods: { slow(): string };
    }
    const slowHandler = createRpcHandler<SlowBoth>({
      methods: { slow: () => new Promise(() => {}) },
    });
    const sessionA = new RpcSession<SlowBoth>(transportA, slowHandler, { role: "initiator" });
    const sessionB = new RpcSession<SlowBoth>(transportB, slowHandler, { role: "acceptor" });

    const pA = sessionA.call("slow");
    const pB = sessionB.call("slow");

    sessionA.close();

    await expect(pA).rejects.toThrow();
    await expect(pB).rejects.toThrow();
  });
});

describe("onClose callback", () => {
  it("fires when transport closes", () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(transportB, undefined, { role: "acceptor" });

    let closeCalled = false;
    sessionA.onClose(() => {
      closeCalled = true;
    });

    transportA.close();
    expect(closeCalled).toBe(true);

    sessionB.close();
  });

  it("fires when session.close() is called", () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(transportA, undefined, { role: "initiator" });
    new RpcSession(transportB, undefined, { role: "acceptor" });

    let closeCalled = false;
    sessionA.onClose(() => {
      closeCalled = true;
    });

    sessionA.close();
    expect(closeCalled).toBe(true);
  });

  it("fires immediately if session is already closed", () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(transportA, undefined, { role: "initiator" });
    new RpcSession(transportB, undefined, { role: "acceptor" });

    sessionA.close();

    let closeCalled = false;
    sessionA.onClose(() => {
      closeCalled = true;
    });
    expect(closeCalled).toBe(true);
  });

  it("supports multiple onClose handlers", () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(transportA, undefined, { role: "initiator" });
    new RpcSession(transportB, undefined, { role: "acceptor" });

    const calls: number[] = [];
    sessionA.onClose(() => calls.push(1));
    sessionA.onClose(() => calls.push(2));
    sessionA.onClose(() => calls.push(3));

    sessionA.close();
    expect(calls).toEqual([1, 2, 3]);
  });
});

describe("Symbol.dispose", () => {
  it("closes the session", () => {
    const [transportA, transportB] = createLinkedTransports();
    const sessionA = new RpcSession(transportA, undefined, { role: "initiator" });
    new RpcSession(transportB, undefined, { role: "acceptor" });

    let closeCalled = false;
    sessionA.onClose(() => {
      closeCalled = true;
    });

    sessionA[Symbol.dispose]();
    expect(closeCalled).toBe(true);
  });
});

describe("session.notify (client-side notifications)", () => {
  it("sends notifications without id in both directions and produces no reply frames", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpyA = vi.spyOn(transportA, "send");
    const sendSpyB = vi.spyOn(transportB, "send");

    const serverEvents: Array<string> = [];
    const clientEvents: Array<{ message: string }> = [];

    interface ClientContract {
      notifications: { onEvent(params: { message: string }): void };
    }
    interface ServerContract {
      methods: { add(params: [number, number]): number };
      notifications: { log(params: { entry: string }): void };
    }

    const sessionA = new RpcSession<ServerContract>(
      transportA,
      createRpcHandler<ClientContract>({
        notifications: { onEvent: (evt) => void clientEvents.push(evt) },
      }),
      { role: "initiator" },
    );
    const sessionB = new RpcSession<ClientContract>(
      transportB,
      createRpcHandler<ServerContract>({
        methods: { add: ([a, b]) => a + b },
        notifications: { log: ({ entry }) => void serverEvents.push(entry) },
      }),
      { role: "acceptor" },
    );

    expect(sessionA.notify("log", { entry: "from-client" })).toBeUndefined();
    expect(sessionB.notify("onEvent", { message: "from-server" })).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(serverEvents).toEqual(["from-client"]);
    expect(clientEvents).toEqual([{ message: "from-server" }]);
    expect(sendSpyA).toHaveBeenCalledTimes(1);
    expect(sendSpyB).toHaveBeenCalledTimes(1);

    const sentA = JSON.parse(sendSpyA.mock.calls[0][0]);
    const sentB = JSON.parse(sendSpyB.mock.calls[0][0]);
    expect(sentA).toEqual({ jsonrpc: "2.0", method: "log", params: { entry: "from-client" } });
    expect(sentB).toEqual({
      jsonrpc: "2.0",
      method: "onEvent",
      params: { message: "from-server" },
    });
    expect("id" in sentA).toBe(false);
    expect("id" in sentB).toBe(false);

    // Notifications do not consume request IDs
    expect(await sessionA.call("add", [2, 3])).toBe(5);
    expect(JSON.parse(sendSpyA.mock.calls[1][0]).id).toBe(1);

    sessionA.close();
    sessionB.close();
  });

  it("reports SEND_FAILED via onError when session is closed or transport.send throws", () => {
    const [transportA, transportB] = createLinkedTransports();
    const errors: RpcProtocolError[] = [];
    interface PingContract {
      notifications: { ping(): void };
    }

    const sessionA = new RpcSession<PingContract>(transportA, undefined, {
      role: "initiator",
      onError: (err) => errors.push(err),
    });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<PingContract>({ notifications: { ping: () => {} } }),
      { role: "acceptor" },
    );

    vi.spyOn(transportA, "send").mockImplementationOnce(() => {
      throw new Error("socket broken");
    });
    expect(() => sessionA.notify("ping")).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe("SEND_FAILED");
    expect(errors[0].method).toBe("ping");

    sessionA.close();
    expect(() => sessionA.notify("ping")).not.toThrow();
    expect(errors).toHaveLength(2);
    expect(errors[1].code).toBe("SEND_FAILED");
    expect(errors[1].method).toBe("ping");

    sessionB.close();
  });

  it("does not send an error reply when remote handler throws on a notification", async () => {
    const [transportA, transportB] = createLinkedTransports();
    const sendSpyB = vi.spyOn(transportB, "send");
    const serverErrors: RpcProtocolError[] = [];
    interface ExplodeContract {
      notifications: { explode(): void };
    }

    const sessionA = new RpcSession<ExplodeContract>(transportA, undefined, { role: "initiator" });
    const sessionB = new RpcSession(
      transportB,
      createRpcHandler<ExplodeContract>({
        notifications: {
          explode: () => {
            throw new Error("boom");
          },
        },
      }),
      { role: "acceptor", onError: (err) => serverErrors.push(err) },
    );

    sessionA.notify("explode");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(sendSpyB).not.toHaveBeenCalled();
    expect(serverErrors).toHaveLength(1);
    expect(serverErrors[0].code).toBe("HANDLER_ERROR");

    sessionA.close();
    sessionB.close();
  });
});
