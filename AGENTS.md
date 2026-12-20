# @jmorrell/jsonrpc

## Tech Stack

- Language: TypeScript 5.x (ES2022 target, ESM)
- Formatting: oxfmt (config in `.oxfmtrc.json`)
- Linting: oxlint (default correctness rules)
- Testing: Vitest with fast-check (property-based). Dual workspace:
  - `unit` project: regular tests in `src/__tests__/*.test.ts`
  - `workers` project: Workers runtime tests in `src/__tests__/*.workers.test.ts` (uses `@cloudflare/vitest-pool-workers`)
- Build: `tsc` (declarations + JS output to `dist/`)
- CI: GitHub Actions (`fmt:check`, `lint`, `build`, `test` on PRs and pushes to `main`)
- Runtime target: Cloudflare Workers (uses Web APIs: `Request`, `Response`, `fetch`, `WebSocketPair`)

## Commands

- `npm run build` - Compile TypeScript to `dist/`
- `npm run typecheck` - Typecheck (including `@ts-expect-error` compile-time contract tests)
- `npm run fmt` - Format all files (`oxfmt`)
- `npm run fmt:check` - Check formatting without modifying files
- `npm run lint` - Lint with `oxlint`
- `npm run lint:fix` - Lint and auto-fix
- `npm run test` - Run tests (`vitest run`)
- `npm run test:watch` - Watch mode

## Project Structure

- `src/core.ts` - Pure-type contract types (`RpcContract`, `RpcCaller`, `RpcHandlers`, `Decoder`, `ParseResult`), server handler registration (`createRpcHandler`), wire format types, error classes (`RpcError`, `RpcProtocolError`), and transport-agnostic JSON-RPC 2.0 processor (`processRpc`, `processSingleRequest`)
- `src/http-batch.ts` - HTTP batch transport: `newHttpBatchRpcResponse` (server) + `newHttpBatchRpcSession` (client with auto-batching, exposing `call`, `notify`, optional `resultDecoders`, and `Symbol.dispose`)
- `src/session.ts` - Bidirectional RPC over message transports (`RpcTransport`, `RpcSessionOptions`, `RpcHandlerInput`, `RpcSession`)
- `src/websocket.ts` - WebSocket transport: `newWorkersWebSocketRpcResponse`, `newWorkersWebSocketRpcSession` (returns `{ ok: true, response, session } | { ok: false, response }`), `newWebSocketRpcSession`
- `src/index.ts` - Single public entry point re-exporting all public values/types plus `newWorkersRpcResponse`
- `src/__tests__/` - Test files (unit, compile-time type tests, and Workers integration)
- `src/__tests__/fixtures/worker.ts` - Test worker entry point for Workers runtime tests

## Conventions

- Always run `npm run fmt` before committing to ensure code passes CI formatting checks
- Zero runtime dependencies
- Pure-type contracts: define contracts as TypeScript interfaces with `methods`, `notifications`, or both (no runtime schema/descriptor declarations and no JS `Proxy` traps)
- Clients share `RpcCaller` (`call("name", params?)` and `notify("name", params?)`), with optional `resultDecoders`
- Server handlers use `createRpcHandler<Contract>({ methods, notifications }, { decoders? })`, which enforces exhaustiveness at compile time and method/notification kind plus unknown-method rejection (`-32601`) at runtime
- Single entry point via `src/index.ts` -- consumers import from `@jmorrell/jsonrpc`
- `core.ts` is internal; public API re-exports what consumers need from it

## Module Dependency Rules

- `core.ts`: no internal imports (leaf module)
- `http-batch.ts`: imports only from `core.ts`
- `session.ts`: imports only from `core.ts`
- `websocket.ts`: imports only from `core.ts` and `session.ts`
- `index.ts`: re-exports from `http-batch.ts`, `session.ts`, `websocket.ts`, and `core.ts`
- No cross-imports between `http-batch.ts` and `session.ts`
