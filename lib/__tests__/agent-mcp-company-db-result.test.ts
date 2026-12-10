import { beforeEach, describe, expect, it, vi } from "vitest";

const { callTool, close, connect } = vi.hoisted(() => ({
  callTool: vi.fn(),
  close: vi.fn(),
  connect: vi.fn(),
}));

vi.mock("@/lib/company-db/mcp-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/company-db/mcp-client")>(),
  createMcpClient: connect,
}));

vi.mock("@/lib/api-auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api-auth")>(),
  getApiKeyAgentContext: async () => ({
    apiKey: {
      keyId: "test-key", userId: "test-user", scopes: ["company_db.read"],
      companyScopeMode: "all_user_companies", defaultCompanyId: "test-company",
      allowedCompanyIds: [],
    },
    companies: [{
      companyId: "test-company", companySlug: "test", companyDbPort: 3100,
      role: "viewer", accessSource: "direct", allowedDomains: null,
      domainAccessLevels: null, domainAccessSource: "role_full",
    }],
  }),
}));

import { handleAgentMcpRequest } from "@/lib/agent/mcp";

async function readTool(name: string, args: Record<string, unknown> = {}) {
  const response = await handleAgentMcpRequest(new Request("http://localhost/api/agent/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  expect(response.status).toBe(200);
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  return JSON.parse(data ? data.slice(6) : text).result;
}

describe("Company-DB results on the agent MCP route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    connect.mockResolvedValue({ callTool, close });
    close.mockResolvedValue(undefined);
  });

  it.each([
    ["query_company_entities", "query_entities", {}],
    ["query_entities", "query_entities", {}],
    ["search_company_entities", "search_entities", { query: "fixture" }],
    ["search_entities", "search_entities", { query: "fixture" }],
    ["get_company_entity", "get_entity", { qualified_id: "fixture" }],
    ["get_entity", "get_entity", { qualified_id: "fixture" }],
  ] as const)("preserves a tool failure through %s", async (name, upstream, args) => {
    callTool.mockResolvedValue({ isError: true, content: [{ type: "text", text: "fixture unavailable" }] });
    const result = await readTool(name, args);
    expect(callTool).toHaveBeenCalledWith({ name: upstream, arguments: expect.any(Object) });
    expect(close).toHaveBeenCalledTimes(1);
    expect(result.content).toEqual([{ type: "text", text: "fixture unavailable" }]);
    expect(result.isError).toBe(true);
  });

  it("preserves structured success", async () => {
    callTool.mockResolvedValue({ isError: false, content: [{ type: "text", text: '{"count":1}' }] });
    const result = await readTool("query_entities");
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ count: 1 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps an empty success distinct from an empty failure", async () => {
    callTool.mockResolvedValueOnce({ content: [] }).mockResolvedValueOnce({ isError: true, content: [] });
    const empty = await readTool("query_entities");
    const failed = await readTool("query_entities");
    expect(empty.isError).not.toBe(true);
    expect(failed.content).toEqual(empty.content);
    expect(close).toHaveBeenCalledTimes(2);
    expect(failed.isError).toBe(true);
  });

  it("reports a rejected read and releases its client", async () => {
    callTool.mockRejectedValue(new Error("fixture unavailable"));
    const result = await readTool("query_entities");
    expect(result.isError).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("denies another company before opening a client", async () => {
    const result = await readTool("query_entities", { company_id: "other-company" });
    expect(result.isError).toBe(true);
    expect(connect).not.toHaveBeenCalled();
  });
});
