import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { transform } from "esbuild";

const release = "dist/azure-release";
await mkdir(`${release}/api/gateway`, { recursive: true });
await mkdir(`${release}/worker`, { recursive: true });
await cp("dist/client", `${release}/client`, { recursive: true });

const configFile = `${release}/client/staticwebapp.config.json`;
const config = JSON.parse(await readFile(configFile, "utf8"));
config.platform = { ...config.platform, apiRuntime: "node:22" };
await writeFile(configFile, JSON.stringify(config, null, 2) + "\n");

for (const file of ["host.json", "package.json", "gateway/function.json"]) {
  await cp(`api/${file}`, `${release}/api/${file}`);
}

// Keep Functions indexing separate from loading the bundled portal.
const portal = await transform(await readFile("api/gateway/index.js", "utf8"), {
  loader: "js",
  platform: "node",
  target: "node22",
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: "inline",
});
await writeFile(`${release}/api/portal.cjs`, portal.code);
await writeFile(`${release}/api/gateway/index.js`, `module.exports = async function gateway(context, req, customEnv) {
  return require("../portal.cjs")(context, req, customEnv);
};
`);

for (const file of ["auth.py", "drive_viewers.py", "engine.py", "function_app.py", "host.json", "requirements.txt", "scanner.py"]) {
  await cp(`azure/function/${file}`, `${release}/worker/${file}`);
}
