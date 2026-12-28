// Node entry point for the wake bus daemon (ADR-0064). Pi runs TypeScript
// sources through its own loader; this launcher teaches plain Node to resolve
// the `.js` relative specifiers in those sources to their `.ts` files.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        specifier.endsWith(".js") &&
        context.parentURL?.startsWith("file:")
      ) {
        const candidate = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) {
          return { url: candidate.href, shortCircuit: true };
        }
      }
      throw error;
    }
  },
});

await import("./entry.ts");
