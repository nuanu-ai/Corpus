import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdir, mkdtemp, rename, rm, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const version = "1.53.0";
// SHA-256 digests published with the official inngest/inngest GitHub release.
const digests = {
  darwin_amd64: "06cdb4e98fe0e419ea2a8f1aa76d93ebe6090a138f580a1ab142d45a77285224",
  darwin_arm64: "41a8410a936680ebee520ec0a6cc4c98f8a8da9f2410feaba73d75c8b6c78871",
  linux_amd64: "9d65fd6968d077ac7350da6260bd7e866b01fe11a5b5493f86d0a28aa79ab0f8",
  linux_arm64: "71107537849881dc460d526f0850c6fdc63505f4df71006e9c063cbccf97f4b6",
  windows_amd64: "dd8103f4d3719bfd58f12e3486366b41142e9e90cebb89cb4c8123a6ba5ddfb0",
  windows_arm64: "648adc744cb49d7d6772529756eaee0b0d64eb9cbed79f30e6c9357e7bb29fec",
};

export async function getInngestBinary() {
  const windows = process.platform === "win32";
  const target = `${windows ? "windows" : process.platform}_${process.arch === "x64" ? "amd64" : process.arch}`;
  if (!Object.hasOwn(digests, target)) throw new Error(`Unsupported Inngest platform: ${target}`);
  const executable = windows ? "inngest.exe" : "inngest";
  const cache = resolve("node_modules/.cache/corpus-inngest");
  const directory = join(cache, `${version}-${target}`);
  const binary = join(directory, executable);
  try {
    await access(binary);
    return binary;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(join(cache, ".download-"));
  try {
    const file = `inngest_${version}_${target}.${windows ? "zip" : "tar.gz"}`;
    const mirrors = [
      `https://cli.inngest.com/artifact/v${version}/${file}`,
      `https://github.com/inngest/inngest/releases/download/v${version}/${file}`,
    ];
    let response;
    for (const url of mirrors) {
      response = await fetch(url, { signal: AbortSignal.timeout(180_000) }).catch(() => undefined);
      if (response?.ok) break;
      await response?.body?.cancel();
    }
    if (!response?.ok) throw new Error(`Cannot download the Inngest release for ${target}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(bytes).digest("hex") !== digests[target]) {
      throw new Error("Inngest release checksum mismatch");
    }
    const archive = join(staging, file);
    await writeFile(archive, bytes);
    execFileSync("tar", ["-xf", archive, "-C", staging, executable, "LICENSE.md"]);
    await unlink(archive);
    await chmod(join(staging, executable), 0o755);
    try {
      await rename(staging, directory);
    } catch (error) {
      // Another invocation can finish downloading this exact release first.
      if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
      await access(binary);
    }
    return binary;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
