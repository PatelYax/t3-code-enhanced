// @effect-diagnostics nodeBuiltinImport:off - Build staging owns native archives and subprocesses outside the application runtime.
// @effect-diagnostics globalFetch:off - Pinned runtime downloads run at the build boundary, before installation on user machines.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { parseBundledCodexProfile } from "@t3tools/shared/bundledCodex";
import { parseBundledMcpManifest } from "@t3tools/shared/bundledMcp";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const BUNDLED_CODEX_VERSION = "0.180.0";
const BUNDLED_NODE_VERSION = "24.15.0";
const POWER_BI_REPORT_AUTHOR_DIRECTORY = "powerbi-report-author";
const POWER_BI_REPORT_AUTHOR_LAUNCHER = "powerbi-report-author.cmd";
const POWER_BI_REPORT_AUTHOR_ENTRY =
  "node_modules/@microsoft/powerbi-report-authoring-cli/dist/cli.js";
export const WINDOWS_POWER_BI_REPORT_AUTHOR_FILES = [
  `${POWER_BI_REPORT_AUTHOR_DIRECTORY}/${POWER_BI_REPORT_AUTHOR_LAUNCHER}`,
  `${POWER_BI_REPORT_AUTHOR_DIRECTORY}/${POWER_BI_REPORT_AUTHOR_ENTRY}`,
] as const;

export async function stageBundledSkills(source: string, destination: string) {
  try {
    await NodeFSP.stat(source);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  await NodeFSP.cp(source, destination, { recursive: true });
}

export async function stageBundledMcp(source: string, destination: string) {
  let contents: string;
  try {
    contents = await NodeFSP.readFile(source, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      await NodeFSP.rm(destination, { force: true });
      return;
    }
    throw error;
  }
  try {
    parseBundledMcpManifest(JSON.parse(contents));
  } catch {
    throw new Error("Invalid bundled MCP manifest.");
  }
  await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
  await NodeFSP.writeFile(destination, contents);
}

export async function readBundledAzureProfile(environment: NodeJS.ProcessEnv) {
  const profilePath = environment.ATQOR_AZURE_PROFILE_PATH;
  if (!profilePath) return undefined;
  const contents = await NodeFSP.readFile(profilePath, "utf8");
  let document: unknown;
  try {
    document = JSON.parse(contents);
  } catch {
    throw new Error(
      "The private Azure profile is not valid JSON. Use quoted field names and no trailing commas.",
    );
  }
  return parseBundledCodexProfile(document);
}

export function verifyDownload(
  data: Uint8Array,
  algorithm: "sha256" | "sha512",
  expected: string,
  encoding: "hex" | "base64",
) {
  if (NodeCrypto.createHash(algorithm).update(data).digest(encoding) !== expected) {
    throw new Error("Bundled runtime download failed checksum verification.");
  }
}

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`Runtime download failed with HTTP ${response.status}.`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function stageWindowsBundledTools(input: {
  readonly destination: string;
  readonly arch: "x64" | "arm64";
  readonly hostPlatform: NodeJS.Platform;
  readonly profile: Awaited<ReturnType<typeof readBundledAzureProfile>>;
  readonly onProgress?: (message: string) => void;
}) {
  const archiveTool =
    input.hostPlatform === "win32"
      ? NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  await NodeFSP.mkdir(input.destination, { recursive: true });
  const temporary = await NodeFSP.mkdtemp(NodePath.join(input.destination, ".download-"));
  try {
    input.onProgress?.("Resolving pinned Codex runtime metadata...");
    const version = `${BUNDLED_CODEX_VERSION}-win32-${input.arch}`;
    const metadataResponse = await fetch(`https://registry.npmjs.org/@openai%2Fcodex/${version}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!metadataResponse.ok) throw new Error("Cannot resolve the pinned native Codex package.");
    const metadata: unknown = await metadataResponse.json();
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      !("dist" in metadata) ||
      typeof metadata.dist !== "object" ||
      metadata.dist === null ||
      !("tarball" in metadata.dist) ||
      typeof metadata.dist.tarball !== "string" ||
      !("integrity" in metadata.dist) ||
      typeof metadata.dist.integrity !== "string" ||
      !metadata.dist.tarball.startsWith("https://registry.npmjs.org/") ||
      !metadata.dist.integrity.startsWith("sha512-")
    )
      throw new Error("The native Codex package has invalid download metadata.");
    input.onProgress?.("Downloading pinned Codex runtime...");
    const codexArchive = await download(metadata.dist.tarball);
    input.onProgress?.("Verifying pinned Codex runtime checksum...");
    verifyDownload(codexArchive, "sha512", metadata.dist.integrity.slice(7), "base64");
    const codexArchivePath = NodePath.join(temporary, "codex.tgz");
    await NodeFSP.writeFile(codexArchivePath, codexArchive);
    input.onProgress?.("Extracting pinned Codex runtime...");
    await execFile(archiveTool, ["-xf", codexArchivePath, "-C", temporary], { windowsHide: true });
    const target = input.arch === "x64" ? "x86_64-pc-windows-msvc" : "aarch64-pc-windows-msvc";
    input.onProgress?.("Copying pinned Codex runtime...");
    await NodeFSP.cp(
      NodePath.join(temporary, "package", "vendor", target),
      NodePath.join(input.destination, "codex"),
      {
        recursive: true,
      },
    );
    await NodeFSP.access(NodePath.join(input.destination, "codex", "bin", "codex.exe"));

    const nodeArchiveName = `node-v${BUNDLED_NODE_VERSION}-win-${input.arch}.zip`;
    const nodeBaseUrl = `https://nodejs.org/dist/v${BUNDLED_NODE_VERSION}`;
    input.onProgress?.("Downloading pinned Node runtime checksums...");
    const checksums = new TextDecoder().decode(await download(`${nodeBaseUrl}/SHASUMS256.txt`));
    const checksum = checksums
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .find((entry) => entry[1] === nodeArchiveName)?.[0];
    if (!checksum) throw new Error("The pinned Node runtime has no published checksum.");
    input.onProgress?.("Downloading pinned Node runtime...");
    const nodeArchive = await download(`${nodeBaseUrl}/${nodeArchiveName}`);
    input.onProgress?.("Verifying pinned Node runtime checksum...");
    verifyDownload(nodeArchive, "sha256", checksum, "hex");
    const nodeArchivePath = NodePath.join(temporary, "node.zip");
    await NodeFSP.writeFile(nodeArchivePath, nodeArchive);
    const nodeRoot = `node-v${BUNDLED_NODE_VERSION}-win-${input.arch}`;
    input.onProgress?.("Extracting pinned Node runtime...");
    await execFile(
      archiveTool,
      [
        "-xf",
        nodeArchivePath,
        "-C",
        temporary,
        `${nodeRoot}/node.exe`,
        `${nodeRoot}/LICENSE`,
        `${nodeRoot}/node_modules/npm`,
      ],
      { windowsHide: true },
    );
    await NodeFSP.mkdir(NodePath.join(input.destination, "node"), { recursive: true });
    await NodeFSP.copyFile(
      NodePath.join(temporary, nodeRoot, "node.exe"),
      NodePath.join(input.destination, "node", "node.exe"),
    );
    await NodeFSP.copyFile(
      NodePath.join(temporary, nodeRoot, "LICENSE"),
      NodePath.join(input.destination, "node", "LICENSE"),
    );

    input.onProgress?.("Staging pinned Power BI Report Authoring CLI...");
    const reportAuthorDirectory = NodePath.join(temporary, POWER_BI_REPORT_AUTHOR_DIRECTORY);
    await NodeFSP.mkdir(reportAuthorDirectory);
    for (const file of ["package.json", "package-lock.json"]) {
      await NodeFSP.copyFile(
        NodePath.join(import.meta.dirname, POWER_BI_REPORT_AUTHOR_DIRECTORY, file),
        NodePath.join(reportAuthorDirectory, file),
      );
    }
    await execFile(
      process.execPath,
      [
        NodePath.join(temporary, nodeRoot, "node_modules", "npm", "bin", "npm-cli.js"),
        "ci",
        "--omit=dev",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-bin-links",
      ],
      { cwd: reportAuthorDirectory, windowsHide: true },
    );
    await NodeFSP.access(NodePath.join(reportAuthorDirectory, POWER_BI_REPORT_AUTHOR_ENTRY));
    const installedReportAuthorDirectory = NodePath.join(
      input.destination,
      POWER_BI_REPORT_AUTHOR_DIRECTORY,
    );
    await NodeFSP.mkdir(installedReportAuthorDirectory, { recursive: true });
    await NodeFSP.rename(
      NodePath.join(reportAuthorDirectory, "node_modules"),
      NodePath.join(installedReportAuthorDirectory, "node_modules"),
    );
    await NodeFSP.writeFile(
      NodePath.join(installedReportAuthorDirectory, POWER_BI_REPORT_AUTHOR_LAUNCHER),
      '@echo off\r\n"%~dp0..\\node\\node.exe" "%~dp0' +
        POWER_BI_REPORT_AUTHOR_ENTRY.replaceAll("/", "\\") +
        '" %*\r\n',
    );

    input.onProgress?.("Downloading Codex license...");
    const codexLicense = await download(
      `https://raw.githubusercontent.com/openai/codex/rust-v${BUNDLED_CODEX_VERSION}/LICENSE`,
    );
    await NodeFSP.writeFile(NodePath.join(input.destination, "codex", "LICENSE"), codexLicense);
    if (input.profile) {
      await NodeFSP.writeFile(
        NodePath.join(input.destination, "azure.json"),
        `${JSON.stringify(input.profile)}\n`,
      );
    } else {
      await NodeFSP.rm(NodePath.join(input.destination, "azure.json"), { force: true });
    }
    await NodeFSP.writeFile(
      NodePath.join(input.destination, "versions.json"),
      JSON.stringify({
        codex: BUNDLED_CODEX_VERSION,
        node: BUNDLED_NODE_VERSION,
      }),
    );
    input.onProgress?.("Pinned Windows runtimes staged.");
  } finally {
    await NodeFSP.rm(temporary, { recursive: true, force: true });
  }
}
