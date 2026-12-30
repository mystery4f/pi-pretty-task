/**
 * Wake bus protocol, canonical instance identity and endpoint/metadata helpers (ADR-0064).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  busAgentDirHash,
  canonicalizeBusInstance,
  decodeBusCursor,
  encodeBusFrame,
  isProcessAlive,
  newBusNonce,
  parseBusFrame,
  readBusMetadata,
  removeBusMetadataIfNonce,
  resolveBusEndpoint,
  WAKE_BUS_METADATA_FILE,
  WAKE_BUS_PROTOCOL_VERSION,
  WAKE_BUS_SOCKET_FILE,
  writeBusMetadata,
} from "../../src/sources/bus/index.js";
import { makeTempDir } from "../support/processes.js";

describe("wake bus protocol", () => {
  it("encodes newline-delimited JSON and rejects malformed or wrong-version frames", () => {
    expect(encodeBusFrame({ v: WAKE_BUS_PROTOCOL_VERSION, type: "ping" })).toBe(
      '{"v":1,"type":"ping"}\n',
    );
    expect(parseBusFrame('{"v":1,"type":"ping"}')).toEqual({
      ok: true,
      message: { v: 1, type: "ping" },
    });
    expect(parseBusFrame("{not json")).toEqual({ ok: false, reason: "frame is not valid JSON" });
    expect(parseBusFrame("[]")).toEqual({ ok: false, reason: "frame must be a JSON object" });
    expect(parseBusFrame('{"v":2,"type":"ping"}')).toMatchObject({
      ok: false,
      reason: expect.stringContaining("unsupported protocol version"),
    });
    expect(parseBusFrame('{"v":1}')).toEqual({
      ok: false,
      reason: "frame.type must be a non-empty string",
    });
  });

  it("canonicalizes user and project instances, params and project boundaries", async () => {
    const temp = await makeTempDir();
    try {
      const userDir = join(temp.path, "user");
      const projectDir = join(temp.path, "project");
      const otherProject = join(temp.path, "other");
      await mkdir(userDir, { recursive: true });
      await mkdir(projectDir, { recursive: true });
      await mkdir(otherProject, { recursive: true });
      const userFile = join(userDir, "ticks.ts");
      const projectFile = join(projectDir, "proj.ts");
      await writeFile(userFile, "export default () => ({ id: 'ticks' });\n");
      await writeFile(projectFile, "export default () => ({ id: 'proj' });\n");

      const user = canonicalizeBusInstance({
        layer: "user",
        file: userFile,
        sourceId: "ticks",
      });
      expect(user.ok).toBe(true);
      if (!user.ok) return;
      expect(user.instance.layer).toBe("user");
      expect(user.instance.file).toBe(userFile);
      expect(user.instance.projectRoot).toBeUndefined();
      expect(user.instance.canonicalParams).toBeUndefined();

      const withParams = canonicalizeBusInstance({
        layer: "user",
        file: userFile,
        sourceId: "ticks",
        params: { b: 1, a: "x" },
      });
      expect(withParams.ok).toBe(true);
      if (!withParams.ok) return;
      expect(withParams.instance.canonicalParams).toBe('{"a":"x","b":1}');
      expect(withParams.instance.instanceKey).not.toBe(user.instance.instanceKey);

      const project = canonicalizeBusInstance({
        layer: "project",
        projectRoot: projectDir,
        file: projectFile,
        sourceId: "proj",
      });
      const other = canonicalizeBusInstance({
        layer: "project",
        projectRoot: otherProject,
        file: projectFile,
        sourceId: "proj",
      });
      expect(project.ok && other.ok).toBe(true);
      if (!project.ok || !other.ok) return;
      expect(project.instance.instanceKey).not.toBe(other.instance.instanceKey);

      expect(
        canonicalizeBusInstance(
          {
            layer: "project",
            projectRoot: projectDir,
            file: projectFile,
            sourceId: "proj",
          },
          { expectedProjectRoot: otherProject },
        ),
      ).toMatchObject({ ok: false, code: "cross-project" });

      expect(
        canonicalizeBusInstance({ layer: "user", file: "relative.ts", sourceId: "x" }),
      ).toMatchObject({ ok: false, code: "invalid-request" });
      expect(
        canonicalizeBusInstance({
          layer: "user",
          file: userFile,
          sourceId: "ticks",
          params: { bad: () => undefined },
        }),
      ).toMatchObject({ ok: false, code: "invalid-request" });
    } finally {
      await temp.dispose();
    }
  });

  it("validates cursors and endpoint names", async () => {
    expect(decodeBusCursor({ epoch: "e1", seq: 2 })).toEqual({ epoch: "e1", seq: 2 });
    expect(decodeBusCursor({ epoch: "", seq: 2 })).toBeUndefined();
    expect(decodeBusCursor({ epoch: "e1", seq: -1 })).toBeUndefined();
    expect(decodeBusCursor({ epoch: "e1", seq: 1.5 })).toBeUndefined();

    const temp = await makeTempDir();
    try {
      const paths = resolveBusEndpoint(temp.path);
      expect(paths.metadataFile.endsWith(WAKE_BUS_METADATA_FILE)).toBe(true);
      expect(paths.protocol).toBe(WAKE_BUS_PROTOCOL_VERSION);
      expect(busAgentDirHash(temp.path)).toMatch(/^[0-9a-f]{16}$/);
      if (process.platform !== "win32") {
        expect(paths.endpoint).toContain(`v${String(WAKE_BUS_PROTOCOL_VERSION)}`);
        expect(paths.endpoint.length).toBeLessThanOrEqual(100);
        const long = join(temp.path, ...Array.from({ length: 8 }, () => "long-segment-name"));
        const longPaths = resolveBusEndpoint(long);
        expect(longPaths.endpoint).toContain(`pi-pretty-task-${busAgentDirHash(long)}-v1.sock`);
        expect(longPaths.endpoint).not.toContain(WAKE_BUS_SOCKET_FILE);
      }
      expect(isProcessAlive(process.pid)).toBe(true);
      expect(isProcessAlive(2_147_483_647)).toBe(false);
    } finally {
      await temp.dispose();
    }
  });

  it("writes metadata and removes it only for the owning nonce", async () => {
    const temp = await makeTempDir();
    try {
      const paths = resolveBusEndpoint(temp.path);
      const nonce = newBusNonce();
      const metadata = {
        pid: process.pid,
        protocol: paths.protocol,
        startedAt: 123,
        nonce,
        endpoint: paths.endpoint,
      };
      await writeBusMetadata(paths, metadata);
      expect(await readBusMetadata(paths)).toEqual(metadata);
      await removeBusMetadataIfNonce(paths, "other");
      expect(await readBusMetadata(paths)).toEqual(metadata);
      await removeBusMetadataIfNonce(paths, nonce);
      expect(await readBusMetadata(paths)).toBeUndefined();
    } finally {
      await temp.dispose();
    }
  });

  it("reads metadata whose daemon pid is dead as absent, and lets stale cleanup unlink it", async () => {
    const temp = await makeTempDir();
    try {
      const paths = resolveBusEndpoint(temp.path);
      const metadata = {
        pid: 2_147_483_647,
        protocol: paths.protocol,
        startedAt: 123,
        nonce: newBusNonce(),
        endpoint: paths.endpoint,
      };
      await writeBusMetadata(paths, metadata);
      expect(await readBusMetadata(paths)).toBeUndefined();
      await removeBusMetadataIfNonce(paths, metadata.nonce);
      await expect(readFile(paths.metadataFile, "utf8")).rejects.toThrow();
    } finally {
      await temp.dispose();
    }
  });
});
