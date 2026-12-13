import { z } from "zod";

export const analysisFields = {
  domain: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{0,63}$/).optional(),
  type: z.string().trim().min(1).max(80).optional(),
  status: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().min(1).max(240).optional()
    .describe("Literal indexed keywords. All terms must match. Omit to inventory the selected scope."),
  group_by: z.enum(["domain", "type", "status"]).optional(),
  sample_limit: z.number().int().min(0).max(8).optional(),
};

export const analysisInput = z.object(analysisFields).strict();
export type AnalysisInput = z.infer<typeof analysisInput>;
