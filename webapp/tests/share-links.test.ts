import { afterEach, expect, test } from "bun:test";
import { LoroApi } from "../src/loro-api";
import { createQueryClient } from "../src/query-client";

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

test("share links of many maps are read a hundred at a time", async () => {
  const ids = Array.from(
    { length: 150 },
    (_, index) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  );
  const asked: string[][] = [];
  const fetcher: typeof fetch = async (url, init) => {
    expect(new URL(String(url)).pathname).toBe("/api/listShareLinks.php");
    const { projectIds } = JSON.parse(String(init?.body)) as {
      projectIds: string[];
    };
    asked.push(projectIds);
    // Maps outside the cloud are left out of the answer.
    return new Response(
      JSON.stringify({
        links: projectIds
          .filter((_, index) => index % 3 !== 2)
          .map((projectId, index) => ({
            projectId,
            token: index % 2 ? "t".repeat(43) : null,
          })),
      }),
    );
  };
  const client = createQueryClient();
  clients.push(client);
  const api = new LoroApi(
    (path) => `https://api.test${path}`,
    fetcher,
    1,
    client,
  );
  const links = await api.shareLinks(ids, new AbortController().signal);
  expect(asked).toEqual([ids.slice(0, 100), ids.slice(100)]);
  expect(links.size).toBe(67 + 34);
  expect(links.get(ids[0])).toBeNull();
  expect(links.get(ids[1])).toBe("t".repeat(43));
  expect(links.has(ids[2])).toBe(false);
});
