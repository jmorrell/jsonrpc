import { createRpcHandler, newWebSocketRpcSession } from "@jmorrell/jsonrpc";
import type { ServerApi, ClientApi, AuditEvent } from "../../src/worker";
import "./style.css";

// ── Connect with bidirectional RPC ──
// The local handler registers notifications the server can push to us.
// Here the server pushes audit events via "onEvent" whenever any client invokes a method.

const wsUrl = `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api`;

const localHandler = createRpcHandler<ClientApi>({
  notifications: {
    onEvent: (event) => {
      appendEvent(event);
    },
  },
});

const session = newWebSocketRpcSession<ServerApi>(wsUrl, localHandler);

// ── Call a server method ──

type Method = keyof ServerApi["methods"];

async function callMethod(method: Method) {
  const resultEl = $(`${method}-result`);

  try {
    const result = await invokeFromInputs(method);
    resultEl.textContent = JSON.stringify(result);
    resultEl.className = "method-result";
  } catch (err) {
    resultEl.textContent = String(err);
    resultEl.className = "method-result error";
  }
}

function invokeFromInputs(method: Method): Promise<unknown> {
  switch (method) {
    case "add":
      return session.call("add", [Number(inputVal("add-a")), Number(inputVal("add-b"))]);
    case "multiply":
      return session.call("multiply", [
        Number(inputVal("multiply-a")),
        Number(inputVal("multiply-b")),
      ]);
    case "greet":
      return session.call("greet", { name: inputVal("greet-name") });
    case "now":
      return session.call("now");
    case "echo": {
      let payload: unknown[];
      try {
        const parsed: unknown = JSON.parse(inputVal("echo-args"));
        payload = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        payload = ["(invalid JSON)"];
      }
      return session.call("echo", payload);
    }
  }
}

// ── Plumbing ──

function $(id: string): HTMLElement {
  return document.getElementById(id)!;
}

function inputVal(id: string): string {
  return ($(id) as HTMLInputElement).value;
}

function formatArgs(args: unknown[]): string {
  return args.map((a) => JSON.stringify(a)).join(", ");
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString();
}

function appendEvent(event: AuditEvent) {
  const log = $("event-log");
  const empty = log.querySelector(".log-empty");
  if (empty) empty.remove();

  const entry = document.createElement("div");
  entry.className = "log-entry";
  entry.innerHTML = `
    <span class="log-time">${formatTime(event.timestamp)}</span>
    <span class="log-call">${event.method}(${formatArgs(event.args)})</span>
    <span class="log-arrow">&rarr;</span>
    <span class="log-result">${JSON.stringify(event.result)}</span>
  `;
  log.appendChild(entry);
  log.scrollTop = log.scrollHeight;
}

(window as any).callMethod = callMethod;
