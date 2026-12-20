import { createRpcHandler, newWorkersRpcResponse } from "@jmorrell/jsonrpc";
import type { JsonRpcParams } from "@jmorrell/jsonrpc";

export interface Api {
  methods: {
    add(params: [number, number]): number;
    multiply(params: [number, number]): number;
    greet(params: { name: string }): string;
    now(): string;
    echo(params: JsonRpcParams): unknown;
  };
}

const handler = createRpcHandler<Api>({
  methods: {
    add: ([a, b]) => a + b,
    multiply: ([a, b]) => a * b,
    greet: ({ name }) => `Hello, ${name}!`,
    now: () => new Date().toISOString(),
    echo: (params) => params,
  },
});

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api") {
      return newWorkersRpcResponse(request, handler);
    }

    return new Response("Not found", { status: 404 });
  },
};
