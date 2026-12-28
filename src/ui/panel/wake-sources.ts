/**
 * The panel's wake-source area: one compact line per source, reported as
 * discovered or rejected by the loader, with its live listeners and last fire.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { canonicalWakeParams } from "../../sources/params.js";
import { formatAge } from "../../tasks/base/format.js";
import { wakeSourceListenerText, wakeSourceStateText } from "../wake-source-view.js";
import type { PanelView } from "./view.js";

function sourceLine(panel: PanelView, source: PanelView["wakeSources"][number]): string {
  const paramsText = source.params === undefined ? "" : ` ${canonicalWakeParams(source.params)}`;
  const name = source.id.length > 0 ? `${source.id}${paramsText}` : "(unnamed)";
  const status = source.listeners.length > 0 ? "listening" : "idle";
  const exclusiveText =
    source.bus?.exclusive === true
      ? source.bus.holder === undefined
        ? " · exclusive free"
        : ` · exclusive @${source.bus.holder.slice(0, 6)}`
      : source.exclusive
        ? " · exclusive"
        : "";
  const busText =
    source.bus === undefined || source.bus.exclusive
      ? ""
      : ` · bus ${String(source.bus.subscribers)}`;
  const listeners = wakeSourceListenerText(source.listeners, panel.source.sessionId);
  const lastEvent =
    source.lastEventAt === undefined
      ? "never"
      : `${formatAge(panel.now() - source.lastEventAt)} ago`;
  const lastError = source.lastError ?? "none";
  return ` ${name} [${source.layer}] ${wakeSourceStateText(source)} · ${status}${exclusiveText}${busText} · listeners ${listeners} · event ${lastEvent} · error ${lastError}`;
}

/** Rows the source area takes from the list body; zero when it has nothing to show. */
export function wakeSourceAreaRows(panel: PanelView): number {
  if (panel.wakeSources.length === 0) return 0;
  const notices = panel.wakeSources.filter((source) => source.exclusiveNotice !== undefined).length;
  return 1 + panel.wakeSources.length + notices;
}

/** The heading and one muted line per source, drawn above the task rows. */
export function renderWakeSources(panel: PanelView): string[] {
  if (panel.wakeSources.length === 0) return [];
  const theme = panel.theme;
  const heading = theme.fg("muted", ` Wake sources · ${String(panel.wakeSources.length)}`);
  const lines = panel.wakeSources.flatMap((source) => {
    const row = theme.fg("muted", sourceLine(panel, source));
    if (source.exclusiveNotice === undefined) return [row];
    return [row, theme.fg("warning", `  ${source.exclusiveNotice}`)];
  });
  return [heading, ...lines];
}
