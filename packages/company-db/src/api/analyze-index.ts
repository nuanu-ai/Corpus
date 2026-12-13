import type Database from "better-sqlite3";
import { analysisInput, type AnalysisInput } from "./analysis-input.js";
import { rowToResult, sanitizeFts5Query, DEFAULT_EXCLUDED_TYPES, type EntityResult } from "../index/query.js";

const MAX_ROWS = 5000;
const MAX_METADATA_BYTES = 32 * 1024 * 1024;
const MAX_ROW_BYTES = 1024 * 1024;
const MAX_RESULT_BYTES = 12 * 1024;
const MAX_GROUPS = 12;

function candidates(db: Database.Database, input: AnalysisInput, domains: readonly string[]) {
  const where: string[] = [];
  const values: (string | number)[] = [];
  if (input.domain) {
    if (!domains.length) throw new Error("Missing domain scope");
    where.push('e.domain IN (' + domains.map(() => "?").join(",") + ')');
    values.push(...domains);
  }
  for (const key of ["type", "status"] as const) {
    if (input[key] !== undefined) {
      where.push(`e.${key} = ?`);
      values.push(input[key]);
    }
  }
  if (!input.type) {
    for (const excluded of DEFAULT_EXCLUDED_TYPES) {
      where.push("e.type <> ?");
      values.push(excluded);
    }
  }
  if (input.query) {
    where.push("entities_fts MATCH ?");
    values.push(sanitizeFts5Query(input.query));
  }
  // The standalone FTS index has independent row IDs. Join on the canonical ID.
  const from = input.query
    ? "entities_fts JOIN entities e ON e.qualified_id = entities_fts.qualified_id"
    : "entities e";
  const sql = `
    SELECT e.qualified_id, e.type, e.domain, e.status, substr(e.title, 1, 160) AS title, e.file_path,
           length(CAST(e.frontmatter AS BLOB)) AS bytes,
           CASE WHEN length(CAST(e.frontmatter AS BLOB)) <= ${MAX_ROW_BYTES}
                THEN e.frontmatter END AS frontmatter
    FROM ${from}
    WHERE ${where.join(" AND ")}
    LIMIT ?`;
  return db.prepare(sql).iterate(...values, MAX_ROWS + 1) as Iterable<Record<string, unknown>>;
}

function evidence(row: EntityResult) {
  return {
    qualified_id: row.qualifiedId,
    domain: row.domain,
    type: row.type,
    status: row.status ?? null,
    title: row.title?.slice(0, 160),
  };
}

function createTitleScorer(query: string | undefined) {
  const terms = query?.toLowerCase().split(/\s+/) ?? [];
  return (title: string | undefined) => {
    const normalized = title?.toLowerCase() ?? "";
    return terms.filter(term => normalized.includes(term)).length;
  };
}

/** Reduce one SQLite snapshot. Only authorized entities may contribute to the answer. */
export function analyzeIndex(
  db: Database.Database,
  input: AnalysisInput,
  domains: readonly string[],
  authorize: (row: EntityResult) => EntityResult | undefined,
) {
  const filters = analysisInput.parse(input);
  const groupBy = filters.group_by ?? "type";
  const limit = filters.sample_limit ?? 5;
  const scoreTitle = createTitleScorer(filters.query);
  const groups = new Map<string | null, number>();
  const documents = new Set<string>();
  const seen = new Set<string>();
  const top: { score: number; item: ReturnType<typeof evidence> }[] = [];
  const deadline = performance.now() + 1500;
  let matched = 0;
  let withoutDocumentId = 0;
  let visited = 0;
  let bytes = 0;
  let partial = false;

  for (const raw of candidates(db, filters, domains)) {
    bytes += Number(raw.bytes);
    if (++visited > MAX_ROWS || bytes > MAX_METADATA_BYTES || performance.now() > deadline) {
      partial = true;
      break;
    }
    if (raw.frontmatter === null) {
      partial = true;
      continue;
    }
    const id = String(raw.qualified_id);
    if (seen.has(id)) continue;
    seen.add(id);
    const row = authorize(rowToResult(raw));
    if (!row) continue;

    matched++;
    const key = row[groupBy] ?? null;
    groups.set(key, (groups.get(key) ?? 0) + 1);
    const doc = row.frontmatter.document_id;
    if (typeof doc === "string" && doc.trim()) documents.add(doc);
    else withoutDocumentId++;

    if (limit === 0) continue;
    const score = scoreTitle(row.title);
    const position = top.findIndex(entry =>
      score > entry.score || (score === entry.score && id < entry.item.qualified_id));
    if (position < 0 && top.length >= limit) continue;
    top.splice(position < 0 ? top.length : position, 0, { score, item: evidence(row) });
    if (top.length > limit) top.pop();
  }

  const buckets = Array.from(groups, ([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
  const result = {
    source: "company_index",
    coverage: partial ? "partial" : "complete",
    matched_entities: matched,
    distinct_document_ids: documents.size,
    entities_without_document_id: withoutDocumentId,
    group_by: groupBy,
    groups: buckets.slice(0, MAX_GROUPS),
    other_entities: buckets.slice(MAX_GROUPS).reduce((n, g) => n + g.count, 0),
    examples: top.map(entry => entry.item),
    next_step: partial
      ? "Counts are lower bounds. Narrow the domain, type, status or keywords before drawing conclusions."
      : "Use get_company_entity with a qualified_id for selected evidence.",
  };
  // Never truncate an identifier or treat a reduced sample as a reduced count.
  while (Buffer.byteLength(JSON.stringify(result, null, 2)) > MAX_RESULT_BYTES) {
    if (result.examples.pop()) continue;
    const removed = result.groups.pop();
    if (!removed) throw new Error("Analysis output exceeds budget");
    result.other_entities += removed.count;
  }
  return result;
}
