/**
 * The panel's wake-source area: one compact line per source, reported as
 * discovered or rejected by the loader, with its live listeners and last fire.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { formatAge } from "../../tasks/base/format.js";
import type { PanelView } from "./view.js";

function stateText(source: PanelView["wakeSources"][number]): string {
  if (source.state === "found") return "found";
  if (source.state === "pending") return "pending confirmation";
  if (source.state === "failed") {
    return source.reason === undefined ? "load failed" : `load failed: ${source.reason}`;
  }
  return source.reason === undefined ? "skipped" : `skipped: ${source.reason}`;
}

function listenerText(panel: PanelView, listeners: readonly string[]): string {
  if (listeners.length === 0) return "none";
  return listeners
    .map((sessionId) =>
      sessionId === panel.source.sessionId ? "this session" : `@${sessionId.slice(0, 6)}`,
    )
    .join(", ");
}

function sourceLine(panel: PanelView, source: PanelView["wakeSources"][number]): string {
  const name = source.id.length > 0 ? source.id : "(unnamed)";
  const status = source.listeners.length > 0 ? "listening" : "idle";
  const listeners = listenerText(panel, source.listeners);
  const lastEvent =
    source.lastEventAt === undefined
      ? "never"
      : `${formatAge(panel.now() - source.lastEventAt)} ago`;
  const lastError = source.lastError ?? "none";
  return ` ${name} [${source.layer}] ${stateText(source)} · ${status} · listeners ${listeners} · event ${lastEvent} · error ${lastError}`;
}

/** Rows the source area takes from the list body; zero when it has nothing to show. */
export function wakeSourceAreaRows(panel: PanelView): number {
  return panel.wakeSources.length === 0 ? 0 : 1 + panel.wakeSources.length;
}

/** The heading and one muted line per source, drawn above the task rows. */
export function renderWakeSources(panel: PanelView): string[] {
  if (panel.wakeSources.length === 0) return [];
  const theme = panel.theme;
  const heading = theme.fg("muted", ` Wake sources · ${String(panel.wakeSources.length)}`);
  const lines = panel.wakeSources.map((source) => theme.fg("muted", sourceLine(panel, source)));
  return [heading, ...lines];
}
