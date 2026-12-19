// src/index.ts

// HTTP batch transport
export { newHttpBatchRpcResponse, newHttpBatchRpcSession } from "./http-batch.js";
export type {
  RpcRequestFn,
  RpcFetchOptions,
  RpcClientOptions,
  HttpBatchRpcSession,
} from "./http-batch.js";

// Session
export { RpcSession } from "./session.js";
export type { RpcTransport, RpcSessionOptions, RpcHandlerInput } from "./session.js";

// WebSocket transport
export {
  newWorkersWebSocketRpcResponse,
  newWorkersWebSocketRpcSession,
  newWebSocketRpcSession,
} from "./websocket.js";
export type { WorkersWebSocketRpcResult } from "./websocket.js";

// Core descriptors, handler, processor, types, and errors
export {
  method,
  notification,
  createRpcHandler,
  processRpc,
  processSingleRequest,
  RpcError,
  RpcProtocolError,
} from "./core.js";
export type {
  Method,
  Notification,
  AnyMethod,
  AnyNotification,
  RpcDescriptor,
  RpcContract,
  RpcParams,
  JsonPrimitive,
  JsonObject,
  JsonValue,
  ParseResult,
  Decoder,
  MethodCodecs,
  NotificationCodecs,
  MethodParams,
  MethodResult,
  NotificationParams,
  CallArgs,
  NotifyArgs,
  AllowedMethods,
  AllowedNotifications,
  RpcCaller,
  MethodHandler,
  NotificationHandler,
  HandlersFor,
  RpcHandler,
  RpcProtocolErrorCode,
  RpcHandlerOptions,
  RpcHandlerContext,
  JsonRpcParams,
  JsonRpcRequest,
  JsonRpcResponse,
  JsonRpcSuccessResponse,
  JsonRpcErrorResponse,
} from "./core.js";

// Convenience dispatcher
import { newHttpBatchRpcResponse } from "./http-batch.js";
import { newWorkersWebSocketRpcResponse } from "./websocket.js";
import type { RpcHandler, RpcHandlerOptions } from "./core.js";

/**
 * Convenience dispatcher for Cloudflare Workers.
 * Routes POST → HTTP batch (with CORS), Upgrade → WebSocket, else → 400.
 */
export async function newWorkersRpcResponse(
  request: Request,
  handler: RpcHandler,
  options?: RpcHandlerOptions,
): Promise<Response> {
  // WebSocket upgrade
  if (request.headers.get("Upgrade") === "websocket") {
    return newWorkersWebSocketRpcResponse(request, handler, options);
  }

  // HTTP POST → batch with CORS
  if (request.method === "POST") {
    const response = await newHttpBatchRpcResponse(request, handler, options);
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    return new Response(response.body, {
      status: response.status,
      headers,
    });
  }

  // Anything else → 400
  return new Response("Bad Request", { status: 400 });
}
