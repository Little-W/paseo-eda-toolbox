import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const sdk = process.env.PASEO_PLUGIN_SDK_DIR
  ? resolve(process.env.PASEO_PLUGIN_SDK_DIR)
  : fileURLToPath(new URL("../../paseo/packages/plugin/dist/", import.meta.url));

const exports = new Map([
  ["@getpaseo/plugin", "index.js"],
  ["@getpaseo/plugin/server", "server/index.js"],
]);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !exports.has(specifier)) throw error;
      const entry = resolve(sdk, exports.get(specifier));
      if (!existsSync(entry)) {
        throw new Error(
          "Build the Paseo plugin SDK or set PASEO_PLUGIN_SDK_DIR to its dist directory",
        );
      }
      return nextResolve(pathToFileURL(entry).href, context);
    }
  },
});
