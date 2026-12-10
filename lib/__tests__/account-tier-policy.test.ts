import { expect, it } from "vitest";
import { auth } from "@/lib/auth";

it("keeps account tier changes outside the profile update flow", async () => {
  const check = auth.options.databaseHooks.user.update.before;
  await expect(check({ name: "Example User" })).resolves.toBeUndefined();
  await expect(check({ tier: "fixture" })).rejects.toMatchObject({ status: "FORBIDDEN" });
});
