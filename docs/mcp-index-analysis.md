# Analyze indexed collections in one call

Ask the agent to count legal records by status, list the types of indexed
records that mention a renewal, or shortlist a few examples before opening
files. Use the MCP tool `analyze_company_entities` with the selected company.

```json
{
  "company_id": "example-company",
  "domain": "legal",
  "query": "renewal",
  "group_by": "status",
  "sample_limit": 3
}
```

For example, ask "Count all legal records by status" or "Hitung semua dokumen hukum berdasarkan status".

Replace the example company ID with one from the session. Omit `query` for an
inventory, or use literal keywords that must all match the full-text index.
Use exact `type` and `status` filters when needed. Group by domain, type
(default) or status. Set `sample_limit` to 0 for counts only, or 1 to 8 for
examples ranked by keyword hits in their titles with stable ID tie-breaking.
Open only selected IDs with `get_company_entity`.

The server uses the existing company membership, `company_db.read` scope,
domain and record permissions. Restricted memberships must specify a permitted
domain. No agent code runs on the server. The tool reads the index without
downloading originals or calling a live connector. It cannot verify unindexed
text, the freshness of a source system or the meaning of a clause.

- Check `isError` before using the result. A failed lookup gives no count.
- `matched_entities` counts unique authorized records. `distinct_document_ids`
  counts distinct primary document IDs where present. Multiple records can
  share a document. `entities_without_document_id` records missing links.
- `coverage: complete` applies to matching indexed records only. Technical
  statement lines are excluded unless their type is explicitly requested.
  `coverage: partial` means lower bounds. Narrow the filters before reporting
  totals. Never sum overlapping keyword searches.
- Per request the reducer processes up to 5,000 candidates and 32 MiB of metadata,
  skipping individual metadata blobs over 1 MiB. It checks a 1.5 second budget
  between rows. The time budget cannot interrupt a running SQLite operation.
  A result contains up to 12 groups, a remainder count and a limited sample.
  The reducer caps its serialized JSON at 12 KiB before MCP framing.
