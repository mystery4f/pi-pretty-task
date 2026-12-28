/**
 * The one read model for wake sources shared by the panel and the
 * `/pretty-task-test-source` command (ADR-0061). It merges the runtime's
 * discovered entries, listeners and workspace dependency results with each
 * event loop's last event and error, and owns the shared status wording.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { basename } from "node:path";
import type { WorkspaceDependenciesResult } from "../sources/dependencies.js";
import { canonicalWakeParams, wakeInstanceKey } from "../sources/params.js";
import { wakeExclusiveNotice } from "../sources/presence.js";
import type { TaskScope } from "../tasks/base/runtime-state.js";
import type { EventRuntime } from "../tasks/loop/event-runtime.js";
import type { LoopTasks } from "../tasks/loop/loop-tasks.js";
import type { PanelWakeSource, PanelWakeSourceState } from "./panel/model.js";

export interface WakeSourceReadView {
  readonly sources: readonly PanelWakeSource[];
  readonly dependencies: readonly WorkspaceDependenciesResult[];
}

export function wakeSourceStateText(source: Pick<PanelWakeSource, "state" | "reason">): string {
  if (source.state === "found") return "found";
  if (source.state === "pending") return "pending confirmation";
  if (source.state === "failed") {
    return source.reason === undefined ? "load failed" : `load failed: ${source.reason}`;
  }
  return source.reason === undefined ? "skipped" : `skipped: ${source.reason}`;
}

export function wakeSourceListenerText(
  listeners: readonly string[],
  currentSessionId: string | undefined,
): string {
  if (listeners.length === 0) return "none";
  return listeners
    .map((sessionId) =>
      sessionId === currentSessionId ? "this session" : `@${sessionId.slice(0, 6)}`,
    )
    .join(", ");
}
function sourceState(entry: {
  readonly status: "loaded" | "pending" | "skipped";
  readonly code?: string;
}): PanelWakeSourceState {
  if (entry.status === "loaded") return "found";
  if (entry.status === "pending") return "pending";
  return entry.code === "read-failed" ||
    entry.code === "import-failed" ||
    entry.code === "factory-failed"
    ? "failed"
    : "skipped";
}

export async function readWakeSourceView(
  events: EventRuntime,
  loops: LoopTasks,
  scope: TaskScope,
): Promise<WakeSourceReadView> {
  const state = await events.wakeSources(scope);
  const stats = new Map<string, { lastEventAt?: number; lastError?: string; errorAt: number }>();
  for (const view of await loops.list(scope)) {
    const task = view.task;
    if (task.kind !== "event-loop") continue;
    const sourceId = task.trigger.source;
    const key =
      task.params === undefined
        ? sourceId
        : wakeInstanceKey(sourceId, canonicalWakeParams(task.params));
    const entry = stats.get(key) ?? { errorAt: 0 };
    if (
      task.lastEventAt !== undefined &&
      (entry.lastEventAt === undefined || task.lastEventAt > entry.lastEventAt)
    ) {
      entry.lastEventAt = task.lastEventAt;
    }
    const errorAt = task.lastFailureAt ?? 0;
    if (task.lastError !== undefined && errorAt >= entry.errorAt) {
      entry.lastError = task.lastError;
      entry.errorAt = errorAt;
    }
    stats.set(key, entry);
  }
  const sources = state.sources.flatMap((entry) => {
    const id = entry.id ?? (entry.file === undefined ? entry.layer : basename(entry.file));
    const exclusive = entry.exclusive === true;
    const notice =
      entry.id === undefined
        ? undefined
        : wakeExclusiveNotice({ id: entry.id, exclusive }, state.listeners, scope.sessionId);
    const base = {
      id,
      ...(entry.id === undefined ? {} : { sourceId: entry.id }),
      ...(entry.file === undefined ? {} : { file: entry.file }),
      ...(entry.code === undefined ? {} : { code: entry.code }),
      layer: entry.layer,
      state: sourceState(entry),
      ...(entry.describe === undefined ? {} : { describe: entry.describe }),
      exclusive,
      ...(notice === undefined ? {} : { exclusiveNotice: notice }),
      ...(entry.reason === undefined ? {} : { reason: entry.reason }),
    };
    if (entry.id === undefined) {
      return [{ ...base, listeners: [] as string[] } satisfies PanelWakeSource];
    }
    const groups = new Map<string, { params?: Record<string, unknown>; listeners: string[] }>();
    for (const record of state.listeners) {
      if (record.sourceId !== entry.id) continue;
      const params = record.params;
      const groupKey = params === undefined ? "" : canonicalWakeParams(params);
      let group = groups.get(groupKey);
      if (group === undefined) {
        group = { ...(params === undefined ? {} : { params }), listeners: [] };
        groups.set(groupKey, group);
      }
      if (!group.listeners.includes(record.sessionId)) {
        group.listeners.push(record.sessionId);
      }
    }
    if (groups.size === 0) groups.set("", { listeners: [] });
    return [...groups.values()].map((group) => {
      const activityKey =
        group.params === undefined ? id : wakeInstanceKey(id, canonicalWakeParams(group.params));
      const activity = stats.get(activityKey);
      return {
        ...base,
        ...(() => {
          const bus = state.busStatuses?.find(
            (status) =>
              status.sourceId === id &&
              (group.params === undefined
                ? status.canonicalParams === undefined
                : status.canonicalParams === canonicalWakeParams(group.params)) &&
              (entry.file === undefined || status.file === entry.file),
          );
          return bus === undefined
            ? {}
            : {
                bus: {
                  subscribers: bus.subscribers,
                  exclusive: bus.exclusive,
                  ...(bus.claim === undefined ? {} : { holder: bus.claim.sessionId }),
                },
              };
        })(),
        ...(group.params === undefined ? {} : { params: group.params }),
        listeners: group.listeners,
        ...(activity?.lastEventAt === undefined ? {} : { lastEventAt: activity.lastEventAt }),
        ...(activity?.lastError === undefined ? {} : { lastError: activity.lastError }),
      } satisfies PanelWakeSource;
    });
  });
  return { sources, dependencies: state.dependencies ?? [] };
}
