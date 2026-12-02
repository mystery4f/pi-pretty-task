import { describe, expect, it } from "vitest";

import { childEnvironment } from "../../src/tasks/process/supervisor.js";

/**
 * The default exists for a measured reason (ADR-0034): Python block-buffers a piped
 * stdout, so without it a running task's log holds nothing to tail. These cases pin
 * the precedence, because a default that wins over the caller's own variables would
 * be a setting nobody can opt out of.
 */
describe("the environment a child starts with", () => {
  it("adds the line-buffering variable to an environment that lacks it", () => {
    expect(childEnvironment({ PATH: "/bin" }, undefined)).toEqual({
      PATH: "/bin",
      PYTHONUNBUFFERED: "1",
    });
  });

  it("keeps a value the inherited environment already holds", () => {
    expect(childEnvironment({ PYTHONUNBUFFERED: "0" }, undefined).PYTHONUNBUFFERED).toBe("0");
  });

  it("lets the call's own variables win", () => {
    expect(childEnvironment({}, { PYTHONUNBUFFERED: "0" }).PYTHONUNBUFFERED).toBe("0");
  });

  it("lets the call blank the variable with an empty string", () => {
    expect(childEnvironment({}, { PYTHONUNBUFFERED: "" }).PYTHONUNBUFFERED).toBe("");
  });

  it("leaves the environment it was given untouched", () => {
    const base = { PATH: "/bin" };
    childEnvironment(base, { EXTRA: "1" });
    expect(Object.keys(base)).toEqual(["PATH"]);
  });
});
