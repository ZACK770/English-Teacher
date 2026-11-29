import { expect, test, vi } from "vitest";
import { checkLiveDeployment } from "../../scripts/deploy-worker.mjs";

const first = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const second = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const sha = "a".repeat(40);
const otherSha = "b".repeat(40);

function check(versions, options = {}) {
  const live = Object.keys(versions).map(version_id => ({
    version_id, percentage: 100 / Object.keys(versions).length,
  }));
  const fetchApi = vi.fn(async url => {
    const id = url.split("/").pop();
    const result = id === "deployments" ? { deployments: [{ versions: live }] }
      : { id, annotations: versions[id] };
    return new Response(JSON.stringify({ success: true, result }));
  });
  return checkLiveDeployment({ token: "test", isAncestor: value => value === sha, fetchApi, ...options });
}

test("requires a Cloudflare token and fails closed on API errors", async () => {
  const fetchApi = vi.fn(async () => new Response(null, { status: 403 }));
  await expect(check({}, { token: "", fetchApi })).rejects.toThrow("Set CLOUDFLARE_API_TOKEN");
  expect(fetchApi).not.toHaveBeenCalled();
  await expect(check({}, { fetchApi })).rejects.toThrow("HTTP 403");
});

test("requires every live version's SHA to be an ancestor of the deploy revision", async () => {
  await expect(check({ [first]: { "workers/tag": sha }, [second]: { "workers/message": `git:${sha}` } })).resolves.toBeUndefined();
  await expect(check({ [first]: { "workers/tag": sha }, [second]: { "workers/tag": otherSha } }, {
    bootstrapVersion: second,
  })).rejects.toThrow("not an ancestor");
  await expect(check({ [first]: { "workers/tag": sha, "workers/message": `git:${otherSha}` } }, {
    bootstrapVersion: first,
  })).rejects.toThrow("conflicting Git SHAs");
});

test("only bootstraps the explicitly named, sole untagged live version", async () => {
  await expect(check({ [first]: {} })).rejects.toThrow("has no Git SHA");
  await expect(check({ [first]: {} }, { bootstrapVersion: second })).rejects.toThrow("has no Git SHA");
  await expect(check({ [first]: {}, [second]: { "workers/tag": sha } }, {
    bootstrapVersion: first,
  })).rejects.toThrow("has no Git SHA");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(check({ [first]: {} }, { bootstrapVersion: first })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(first));
  } finally {
    warn.mockRestore();
  }
});
