import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createIndexDb } from "../../src/index/schema.js";
import { createQueryService } from "../../src/api/query-service.js";
import type { Caller, PolicyConfig } from "../../src/api/policy-engine.js";
import { startMcpHttpServer } from "../../src/api/mcp-transport.js";
import { buildSignedInternalHeaders } from "../../src/internal-auth.js";
import type { WriteQueue } from "../../src/queue/write-queue.js";

const policy = {
  roles: { owner: { domains: ["legal"], field_levels: ["public"], can_submit: false } },
  tools: {},
} as PolicyConfig;
const caller: Caller = { id: "tester", role: "owner", authenticatedVia: "internal_service" };
let db: ReturnType<typeof createIndexDb>;

function seed(count: number) {
  const insert = db.prepare(`INSERT INTO entities
    (qualified_id,type,domain,file_path,frontmatter,title,status,local_id)
    VALUES (?, 'document_import', ?, ?, ?, ?, ?, ?)`);
  const index = db.prepare("INSERT INTO entities_fts(qualified_id, title, body) VALUES (?, ?, ?)");
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = "sample-" + i;
      const title = i === count - 1 ? "Renewal contract" : "Agreement";
      insert.run(id, "legal", id + ".qmd", JSON.stringify({
        document_id: "source-" + i,
        line_items: ["SYNTHETIC_PRIVATE_VALUE".repeat(80)],
      }), title, i % 2 ? "active" : "draft", id);
      index.run(id, title, "renewal clause");
    }
    insert.run("hidden", "people", "private.qmd", "{}", "Hidden renewal", "private", "hidden");
    index.run("hidden", "Hidden renewal", "renewal clause");
  })();
}

beforeEach(() => {
  db = createIndexDb(":memory:");
  db.exec("DROP TABLE entities_fts; CREATE VIRTUAL TABLE entities_fts USING fts5(qualified_id,title,body)");
});
afterEach(() => db.close());

describe("bounded index analysis", () => {
  it("reduces 1,200 sources via one signed MCP call with no raw file reads", async () => {
    seed(1200);
    const service = createQueryService(db, policy);
    const handle = await startMcpHttpServer({
      port: 0, tenantSlug: "sample", serviceSecrets: { test: "fixture-only" },
      queryService: service, writeQueue: {} as WriteQueue, policy,
    });
    const url = new URL("http://127.0.0.1:" + handle.port + "/mcp");
    let calls = 0;
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: async (input, init) => {
        const body = String(init?.body ?? "");
        if (body && JSON.parse(body).method === "tools/call") calls++;
        const signed = buildSignedInternalHeaders({
          serviceId: "test", serviceSecret: "fixture-only", method: init?.method ?? "GET",
          path: "/mcp", companySlug: "sample", callerId: caller.id, callerRole: caller.role, body,
        });
        const headers = new Headers(init?.headers);
        for (const [key, value] of Object.entries(signed)) headers.set(key, value);
        return fetch(input, { ...init, headers });
      },
    });
    const client = new Client({ name: "sample", version: "1" });
    try {
      const headers = buildSignedInternalHeaders({
        serviceId: "test", serviceSecret: "fixture-only", method: "POST",
        path: "/mcp", companySlug: "sample", callerId: caller.id, callerRole: caller.role, body: "{}",
      });
      const mismatch = await fetch(url, {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(mismatch.status).toBe(401);
      await mismatch.text();
      await client.connect(transport);
      const start = performance.now();
      const response = CallToolResultSchema.parse(await client.callTool({
        name: "analyze_entities", arguments: { query: "renewal", group_by: "status" },
      }));
      expect(calls).toBe(1);
      expect(response.isError).not.toBe(true);
      const item = response.content[0];
      if (item.type !== "text") throw new Error("Expected a text result");
      const result = JSON.parse(item.text);
      expect(result).toMatchObject({
        coverage: "complete", matched_entities: 1200, distinct_document_ids: 1200,
        groups: [{ value: "active", count: 600 }, { value: "draft", count: 600 }],
      });
      expect(result.examples).toHaveLength(5);
      expect(result.examples[0].qualified_id).toBe("sample-1199");
      expect(item.text).not.toMatch(/hidden|SYNTHETIC_PRIVATE_VALUE|\.qmd/);
      expect(Buffer.byteLength(item.text)).toBeLessThan(4096);
      console.info("Analysis benchmark", { calls, bytes: Buffer.byteLength(item.text), ms: Math.round(performance.now() - start) });
    } finally {
      await client.close();
      await handle.close();
    }
  });

  it("filters before sampling, counts distinct documents and ignores duplicate search hits", () => {
    seed(1200);
    db.prepare("UPDATE entities SET frontmatter=? WHERE domain='legal'").run('{"document_id":"one"}');
    db.prepare("INSERT INTO entities_fts(qualified_id, body) VALUES ('sample-1199','renewal clause')").run();
    const service = createQueryService(db, policy);
    const result = service.analyze(caller, { query: "renewal clause", status: "active", sample_limit: 0 });
    expect(result).toMatchObject({ matched_entities: 600, distinct_document_ids: 1, examples: [] });
    expect(service.analyze(caller, { query: "nonexistent" }).matched_entities).toBe(0);
    expect(() => service.analyze(caller, { domain: "people" })).toThrow();
    expect(() => service.analyze(caller, { sample_limit: 9 })).toThrow();
  });

  it("finds late records and includes the same legacy domain aliases as query", () => {
    seed(1200);
    db.exec("UPDATE entities SET domain='misc',status='pending' WHERE qualified_id='sample-1199'");
    const service = createQueryService(db, {
      ...policy, roles: { ...policy.roles, owner: { ...policy.roles.owner, domains: ["documents"] } },
    });
    const result = service.analyze(caller, { domain: "documents", query: "renewal", status: "pending" });
    expect(result).toMatchObject({ coverage: "complete", matched_entities: 1 });
    expect(result.examples.map(x => x.qualified_id)).toEqual(["sample-1199"]);
  });

  it("marks capped counts partial and bounds output without breaking evidence IDs", () => {
    seed(5001);
    db.exec("UPDATE entities SET title=hex(zeroblob(900)), status=hex(zeroblob(800)) WHERE domain='legal'");
    const result = createQueryService(db, policy).analyze(caller, { domain: "legal", group_by: "status" });
    expect(result.coverage).toBe("partial");
    expect(result.matched_entities).toBeLessThanOrEqual(5000);
    expect(result.matched_entities).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(12288);
  });
});
