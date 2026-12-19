import { createRpcHandler, method, newWorkersRpcResponse } from "@jmorrell/jsonrpc";

export const add = method<{ a: number; b: number }, number>("add");
export const multiply = method<{ a: number; b: number }, number>("multiply");
export const greet = method<{ name: string }, string>("greet");
export const now = method<void, string>("now");
export const echo = method<unknown[] | Record<string, unknown>, unknown>("echo");

export const api = { add, multiply, greet, now, echo };

const handler = createRpcHandler(api, {
  add: ({ a, b }) => a + b,
  multiply: ({ a, b }) => a * b,
  greet: ({ name }) => `Hello, ${name}!`,
  now: () => new Date().toISOString(),
  echo: (params) => params,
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
