/**
 * The wake source detail page (ADR-0063): one source's discovery state and its
 * newest wake events, read through the panel's source and rendered newest first.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { canonicalWakeParams } from "../../sources/params.js";
import { formatAge, formatClockTime } from "../../tasks/base/format.js";
import { wakeSourceListenerText, wakeSourceStateText } from "../wake-source-view.js";
import { fittedFooter, SOURCE_KEYS } from "./keys.js";
import { LIST_VISIBLE_ROWS } from "./model.js";
import { detailRows } from "./render-parts.js";
import type { PanelView } from "./view.js";

/** Rows the source history window shows; scrolling clamps against the same count. */
export function sourceHistoryWindow(panel: Pick<PanelView, "renderHeight" | "notice">): number {
  const notice = panel.notice === undefined ? 0 : 1;
  return detailRows(panel.renderHeight, 4 + notice, LIST_VISIBLE_ROWS, 2).window;
}

/** Draw the source page: header, history heading, newest-first rows and the keys. */
export function renderSourceDetail(panel: PanelView, width: number): string[] {
  const theme = panel.theme;
  const id = panel.sourceId ?? "";
  const source = panel.wakeSources.find((candidate) => (candidate.sourceId ?? candidate.id) === id);
  const paramsText = source?.params === undefined ? "" : ` ${canonicalWakeParams(source.params)}`;
  const stateText = source === undefined ? "unknown" : wakeSourceStateText(source);
  const exclusiveText = source?.exclusive === true ? " · exclusive" : "";
  const lastEvent =
    source?.lastEventAt === undefined
      ? "never"
      : `${formatAge(panel.now() - source.lastEventAt)} ago`;
  const facts = `${source?.describe === undefined ? "" : `${source.describe} · `}event ${lastEvent} · error ${source?.lastError ?? "none"}`;
  const listenerText =
    source === undefined
      ? "none"
      : wakeSourceListenerText(source.listeners, panel.source.sessionId);

  const entries = [...panel.sourceHistory].toReversed();
  const visible = sourceHistoryWindow(panel);
  const maxTop = Math.max(0, entries.length - visible);
  const top = Math.min(Math.max(0, panel.sourceTop), maxTop);
  const body: string[] = [
    theme.fg("muted", `  ${facts}`),
    theme.fg("muted", ` Wake history · ${String(entries.length)}`),
  ];

  if (entries.length === 0) {
    body.push(theme.fg("muted", "  no wake events recorded yet"));
  } else {
    const shown = entries.slice(top, top + visible);
    for (const entry of shown) {
      const outcomes = entry.outcomes
        .map((item) => `${item.loopId === "" ? "source" : item.loopId} ${item.outcome}`)
        .join(" · ");
      const suffix = outcomes === "" ? "" : ` ${outcomes}`;
      body.push(`  ${formatClockTime(entry.at)} ${entry.key}${suffix}`);
    }
    if (top > 0 || top + shown.length < entries.length) {
      body.push(
        theme.fg(
          "muted",
          `  Showing ${String(top + 1)}-${String(top + shown.length)} of ${String(entries.length)}`,
        ),
      );
    }
  }
  if (panel.notice !== undefined) body.push(theme.fg("warning", `  ${panel.notice}`));

  return panel.frame(
    `source: ${id}${paramsText}`,
    `${stateText} · listeners ${listenerText}${exclusiveText}`,
    body,
    fittedFooter(SOURCE_KEYS, Math.max(1, width - 2)),
    width,
  );
}
