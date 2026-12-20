import { describe, it, expect } from "vitest";
import { newWorkersWebSocketRpcResponse, newWorkersWebSocketRpcSession } from "../websocket.js";

describe("WebSocket transport and RPC", () => {
  describe("newWorkersWebSocketRpcResponse", () => {
    it("should return 400 for non-upgrade requests", () => {
      const request = new Request("http://example.com", { method: "GET" });
      const response = newWorkersWebSocketRpcResponse(request);

      expect(response.status).toBe(400);
    });

    it("should return 400 for requests without Upgrade header", () => {
      const request = new Request("http://example.com");
      const response = newWorkersWebSocketRpcResponse(request);

      expect(response.status).toBe(400);
    });
  });

  describe("newWorkersWebSocketRpcSession", () => {
    it("should return { ok: false, response: 400 } for non-upgrade requests without a session", () => {
      const request = new Request("http://example.com", { method: "GET" });
      const result = newWorkersWebSocketRpcSession(request);

      expect(result.ok).toBe(false);
      expect(result.response.status).toBe(400);
      expect("session" in result).toBe(false);
    });
  });
});
