// Test worker for Workers runtime tests
import {
  createRpcHandler,
  method,
  newWorkersRpcResponse,
  newWorkersWebSocketRpcSession,
  notification,
} from "../../index.js";

export const add = method<[number, number], number>("add");
export const greet = method<{ name: string }, string>("greet");
export const echo = method<unknown[] | Record<string, unknown>, unknown>("echo");
export const log = notification<{ event: string }>("log");

export const getMultiplier = method<void, number>("getMultiplier");
export const addWithClientMultiplier = method<[number, number], number>("addWithClientMultiplier");

const service = createRpcHandler(
  { add, greet, echo, log },
  {
    add: ([a, b]) => a + b,
    greet: ({ name }) => `Hello, ${name}!`,
    echo: (params) => params,
    log: () => {},
  },
);

const clientApi = { getMultiplier };
const bidirectionalApi = { addWithClientMultiplier };

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Bidirectional test endpoint: server method calls back to client
    if (url.pathname === "/bidirectional") {
      const upgrade = newWorkersWebSocketRpcSession<typeof clientApi>(request, (session) =>
        createRpcHandler(bidirectionalApi, {
          addWithClientMultiplier: async ([a, b]) => {
            const multiplier = await session.call(getMultiplier);
            return (a + b) * multiplier;
          },
        }),
      );
      return upgrade.response;
    }

    return newWorkersRpcResponse(request, service);
  },
};
