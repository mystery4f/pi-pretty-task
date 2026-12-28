/**
 * Daemon process entry for the machine-wide wake source bus (ADR-0064).
 * Launched by `launch.mjs` from `WakeBusClient`; never imported by pi.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { runBusDaemon } from "./daemon.js";

const exitCode = await runBusDaemon(process.argv.slice(2));
process.exitCode = exitCode;
