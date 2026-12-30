/**
 * Per-agentDir endpoint paths and tiny metadata helpers for the wake bus
 * (ADR-0064). The socket sits in the agent's runtime directory when the path
 * fits a Unix socket; the address is published atomically in bus-v1.json.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeAtomic } from "../../tasks/base/atomic.js";
import { wakeParamsHash } from "../params.js";
import { safeSourceSegment } from "../state.js";
import {
  WAKE_BUS_LOG_FILE,
  WAKE_BUS_METADATA_FILE,
  WAKE_BUS_PROTOCOL_VERSION,
  WAKE_BUS_STATE_DIRECTORY,
  type WakeBusLayer,
} from "./protocol.js";

export interface WakeBusEndpointInfo {
  readonly agentDir: string;
  readonly runtimeDir: string;
  readonly stateDir: string;
  readonly logFile: string;
  readonly metadataFile: string;
  readonly endpoint: string;
  readonly protocol: number;
}

export interface WakeBusMetadata {
  readonly pid: number;
  readonly protocol: number;
  readonly startedAt: number;
  readonly nonce: string;
  readonly endpoint: string;
}

function canonicalAgentDir(agentDir: string): string {
  try {
    return realpathSync(agentDir);
  } catch {
    return resolve(agentDir);
  }
}

export function busAgentDirHash(agentDir: string): string {
  return createHash("sha256")
    .update(canonicalAgentDir(agentDir), "utf8")
    .digest("hex")
    .slice(0, 16);
}

function unixEndpoint(runtimeDir: string, agentDir: string, protocol: number): string {
  const preferred = join(runtimeDir, `bus-v${String(protocol)}.sock`);
  if (Buffer.byteLength(preferred, "utf8") <= 100) return preferred;
  return join(tmpdir(), `pi-pretty-task-${busAgentDirHash(agentDir)}-v${String(protocol)}.sock`);
}

export function resolveBusEndpoint(
  agentDir: string,
  protocol = WAKE_BUS_PROTOCOL_VERSION,
): WakeBusEndpointInfo {
  const canonical = canonicalAgentDir(agentDir);
  const runtimeDir = join(canonical, "pretty-task", "bus");
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\pi-pretty-task-${busAgentDirHash(canonical)}-v${String(protocol)}`
      : unixEndpoint(runtimeDir, canonical, protocol);
  return {
    agentDir: canonical,
    runtimeDir,
    stateDir: join(runtimeDir, WAKE_BUS_STATE_DIRECTORY),
    logFile: join(runtimeDir, WAKE_BUS_LOG_FILE),
    metadataFile: join(runtimeDir, WAKE_BUS_METADATA_FILE),
    endpoint,
    protocol,
  };
}

export async function ensureBusRuntimeDirectories(paths: WakeBusEndpointInfo): Promise<void> {
  await mkdir(paths.runtimeDir, { recursive: true, mode: 0o700 });
  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    await chmod(paths.runtimeDir, 0o700).catch(() => undefined);
    await chmod(paths.stateDir, 0o700).catch(() => undefined);
  }
}

export function busSourceStatePath(
  paths: WakeBusEndpointInfo,
  layer: WakeBusLayer,
  projectRoot: string | undefined,
  sourceId: string,
  canonicalParams?: string,
): string {
  const suffix = canonicalParams === undefined ? "" : `.${wakeParamsHash(canonicalParams)}`;
  const name = `${safeSourceSegment(sourceId)}${suffix}.json`;
  if (layer === "user") return join(paths.stateDir, "user", name);
  const rootHash = createHash("sha256")
    .update(projectRoot ?? "", "utf8")
    .digest("hex")
    .slice(0, 16);
  return join(paths.stateDir, `project-${rootHash}`, name);
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function newBusNonce(): string {
  return randomUUID();
}

export async function readBusMetadata(
  paths: WakeBusEndpointInfo,
): Promise<WakeBusMetadata | undefined> {
  let text: string;
  try {
    text = await readFile(paths.metadataFile, "utf8");
  } catch {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.pid !== "number" ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0 ||
    record.protocol !== paths.protocol ||
    typeof record.startedAt !== "number" ||
    typeof record.nonce !== "string" ||
    record.nonce.length === 0 ||
    record.endpoint !== paths.endpoint
  ) {
    return undefined;
  }
  // A daemon killed hard (TerminateProcess on Windows, SIGKILL, or a crash)
  // leaves bus-v1.json behind because no stop cleanup runs (ADR-0064); a dead
  // pid means there is no daemon to talk to, so the record reads as absent.
  if (!isProcessAlive(record.pid)) return undefined;
  return {
    pid: record.pid,
    protocol: record.protocol,
    startedAt: record.startedAt,
    nonce: record.nonce,
    endpoint: record.endpoint,
  };
}

export async function writeBusMetadata(
  paths: WakeBusEndpointInfo,
  metadata: WakeBusMetadata,
): Promise<void> {
  await ensureBusRuntimeDirectories(paths);
  await writeAtomic(paths.metadataFile, `${JSON.stringify(metadata, null, 2)}\n`);
}

export async function removeBusMetadataIfNonce(
  paths: WakeBusEndpointInfo,
  nonce: string,
): Promise<void> {
  const metadata = await readBusMetadata(paths);
  if (metadata !== undefined && metadata.nonce !== nonce) return;
  await unlink(paths.metadataFile).catch(() => undefined);
}

export async function canonicalProjectRoot(projectDir: string): Promise<string> {
  try {
    return await realpath(projectDir);
  } catch {
    return resolve(projectDir);
  }
}
