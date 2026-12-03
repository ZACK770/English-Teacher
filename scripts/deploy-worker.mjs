import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const productionBranch = "cloudflare-engine";
const accountId = "da53b4cd888030bba791621ea1a39f8c";
const workerUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/`;
const pilotWorker = "english-teacher-pilot-888";
const shaPattern = /^[0-9a-f]{40}$/;
const versionPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const bootstrapVariable = "ENGLISH_ENGINE_BOOTSTRAP_VERSION";
const wrapperVariable = "ENGLISH_ENGINE_WRANGLER_WRAPPER";
const pilotQASecretsVariable = "ENGLISH_PILOT_QA_SECRETS_FILE";

async function readCloudflare(path, token, fetchApi, worker) {
  const response = await fetchApi(workerUrl + worker + path, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Cloudflare ${path} request failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (!data.success || !data.result) throw new Error(`Unexpected Cloudflare response for ${path}.`);
  return data.result;
}

export async function checkLiveDeployment({ token, bootstrapVersion, isAncestor, fetchApi = fetch, worker = "english-engine" }) {
  if (!token?.trim()) throw new Error(`Set CLOUDFLARE_API_TOKEN with access to ${worker} before deploying.`);
  const { deployments } = await readCloudflare("/deployments", token, fetchApi, worker);
  const live = deployments?.[0]?.versions?.filter(version => version.percentage > 0);
  if (!live?.length || live.some(version => !versionPattern.test(version.version_id))) {
    throw new Error(`Could not identify the live ${worker} version(s).`);
  }
  for (const { version_id: id } of live) {
    const version = await readCloudflare(`/versions/${id}`, token, fetchApi, worker);
    if (version.id !== id) throw new Error(`Cloudflare returned the wrong version for ${id}.`);
    const tag = version.annotations?.["workers/tag"];
    const message = version.annotations?.["workers/message"];
    const tagSha = shaPattern.test(tag) ? tag : undefined;
    const messageSha = /^git:([0-9a-f]{40})$/.exec(message)?.[1];
    if (tagSha && messageSha && tagSha !== messageSha) {
      throw new Error(`Live version ${id} has conflicting Git SHAs.`);
    }
    const sha = tagSha ?? messageSha;
    if (!sha) {
      if (worker === "english-engine" && live.length === 1 && bootstrapVersion === id) {
        console.warn(`Bootstrapping untagged english-engine version ${id}; remove ${bootstrapVariable} after deployment.`);
        continue;
      }
      throw new Error(`Live version ${id} has no Git SHA. For a verified one-time bootstrap, set ${bootstrapVariable}=${id}.`);
    }
    if (!isAncestor(sha)) throw new Error(`Live version ${id} uses Git SHA ${sha}, which is not an ancestor of HEAD. Merge it before deploying.`);
  }
}

function git(...args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout.trim();
}

function prepareRevision() {
  const branch = process.env.WORKERS_CI_BRANCH || git("branch", "--show-current");
  if (branch !== productionBranch) throw new Error(`Production deploys require ${productionBranch}; got ${branch || "detached HEAD"}.`);
  const head = git("rev-parse", "HEAD");
  if (git("status", "--porcelain")) throw new Error("Production deploys require a clean Git checkout.");
  if (process.env.WORKERS_CI_BRANCH) {
    if (process.env.WORKERS_CI_COMMIT_SHA !== head) throw new Error("Workers Builds checkout does not match WORKERS_CI_COMMIT_SHA.");
  } else {
    const [remoteHead] = git("ls-remote", "--exit-code", "origin", `refs/heads/${productionBranch}`).split(/\s+/);
    if (remoteHead !== head) throw new Error(`Deploy only the merged tip of origin/${productionBranch}.`);
  }
  return head;
}

function isAncestor(sha) {
  const contains = () => spawnSync("git", ["merge-base", "--is-ancestor", sha, "HEAD"]).status === 0;
  if (contains()) return true;
  if (git("rev-parse", "--is-shallow-repository") !== "true") return false;
  git("fetch", "--unshallow", "origin", productionBranch);
  return contains();
}

// Use Wrangler's additive upload flag on the same Git-tagged pilot version.
export function pilotQASecretFlags({ pilot, dryRun, path = process.env[pilotQASecretsVariable] }) {
  if (!path) return [];
  if (!pilot || dryRun) throw new Error(pilotQASecretsVariable + " is only allowed for a real --pilot deploy.");
  if (!isAbsolute(path)) throw new Error("Pilot QA secrets file requires a private absolute path outside the repository.");
  try {
    const file = realpathSync(path);
    const repo = realpathSync(resolve(import.meta.dirname,".."));
    const rel = relative(repo,file);
    if (!rel || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))) {
      throw new Error("repository path");
    }
    const st = lstatSync(path);
    if (!st.isFile() || (st.mode & 0o077) || st.size > 512 ||
        (typeof process.getuid === "function" && st.uid !== process.getuid())) {
      throw new Error("not private");
    }
    // JSON only; dotenv expansions and any other secret names are rejected.
    const value = JSON.parse(readFileSync(file,"utf8"));
    if (!value || Array.isArray(value) || typeof value !== "object" ||
        Object.keys(value).length !== 1 || !Object.hasOwn(value,"PBX_PILOT_QA_TOKEN") ||
        typeof value.PBX_PILOT_QA_TOKEN !== "string" || !/^[a-fA-F0-9]{64}$/.test(value.PBX_PILOT_QA_TOKEN)) {
      throw new Error("invalid schema");
    }
    return ["--secrets-file",file];
  } catch {
    // Never include file contents, value, or parse exception in logs.
    throw new Error("Pilot QA secrets file must be private outside the repository, JSON with only a 64-hex PBX_PILOT_QA_TOKEN.");
  }
}

export async function main(args) {
  const [mode] = args;
  if (mode === "--require-wrapper") {
    if (["deploy", "versions upload"].includes(process.env.WRANGLER_COMMAND) && !process.env[wrapperVariable]) {
      throw new Error("Run npm run deploy for english-engine (npm run deploy -- --dry-run for a dry run).");
    }
    return;
  }
  const buildCheck = mode === "--build-check";
  const pilot = mode === "--pilot" || mode === "--pilot-dry-run";
  const dryRun = mode === "--dry-run" || mode === "--pilot-dry-run" || buildCheck;
  if (args.length && (args.length !== 1 || (!dryRun && !pilot))) throw new Error("Usage: npm run deploy [-- --dry-run|--pilot|--pilot-dry-run]");
  const qaSecretFlags = pilotQASecretFlags({pilot,dryRun});
  if (!dryRun && !process.env.CLOUDFLARE_API_TOKEN?.trim()) {
    throw new Error("Set CLOUDFLARE_API_TOKEN with access to english-engine before deploying.");
  }
  const head = dryRun ? undefined : prepareRevision();
  const localWrangler = resolve(import.meta.dirname, "../cloudflare/node_modules/.bin/wrangler");
  const command = existsSync(localWrangler) ? [localWrangler] : ["npx", "--yes", "wrangler@4.157.0"];
  const flags = dryRun ? ["--dry-run"] : ["--tag", head, "--message", `git:${head}`];
  if (buildCheck) flags.push("--assets", "../app/static", "--outdir", ".wrangler/build");
  if (!buildCheck && !pilot) {
    const build = spawnSync("npm", ["run", "build"], {
      cwd: resolve(import.meta.dirname, ".."),
      stdio: "inherit",
    });
    if (build.error) throw build.error;
    if (build.status !== 0) throw new Error("Frontend build failed.");
  }
  if (pilot) flags.push("--config", "cloudflare/wrangler.pbx-pilot.toml",...qaSecretFlags);
  if (!dryRun) await checkLiveDeployment({
    token: process.env.CLOUDFLARE_API_TOKEN,
    bootstrapVersion: process.env[bootstrapVariable],
    isAncestor,
    worker: pilot ? pilotWorker : "english-engine",
  });
  const result = spawnSync(command[0], [...command.slice(1), "deploy", ...flags], {
    stdio: "inherit",
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId, [wrapperVariable]: "1" },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(`english-engine deploy blocked: ${error.message}`);
    process.exitCode = 1;
  });
}
