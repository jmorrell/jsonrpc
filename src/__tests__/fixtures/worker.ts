// Test worker for Workers runtime tests
import {
  createRpcHandler,
  newWorkersRpcResponse,
  newWorkersWebSocketRpcSession,
} from "../../index.js";
import type { JsonRpcParams } from "../../index.js";

export interface WorkerContract {
  methods: {
    add(params: [number, number]): number;
    greet(params: [string]): string;
    echo(params?: JsonRpcParams): unknown;
  };
  notifications: {
    track(params?: JsonRpcParams): void;
  };
}

export interface BiServerContract {
  methods: {
    addWithClientMultiplier(params: [number, number]): Promise<number>;
  };
}

export interface BiClientContract {
  methods: {
    getMultiplier(): number;
  };
}

const handler = createRpcHandler<WorkerContract>({
  methods: {
    add: ([a, b]) => a + b,
    greet: ([name]) => `Hello, ${name}!`,
    echo: (params) => params,
  },
  notifications: {
    track: () => {},
  },
});

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Bidirectional test endpoint: server method calls back to client without TDZ
    if (url.pathname === "/bidirectional") {
      const upgrade = newWorkersWebSocketRpcSession<BiClientContract>(request, (session) =>
        createRpcHandler<BiServerContract>({
          methods: {
            addWithClientMultiplier: async ([a, b]) => {
              const multiplier = await session.call("getMultiplier");
              return (a + b) * multiplier;
            },
          },
        }),
      );
      return upgrade.response;
    }

    return newWorkersRpcResponse(request, handler);
  },
};
