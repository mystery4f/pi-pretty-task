/**
 * Machine-wide wake-source bus client surface (ADR-0064).
 *
 * The daemon entry lives in `entry.ts` and must not be imported by the
 * extension process; this index exposes only the protocol, endpoint helpers
 * and client used by sessions.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export * from "./client.js";
export * from "./endpoint.js";
export * from "./protocol.js";
export * from "./session-cursor.js";
