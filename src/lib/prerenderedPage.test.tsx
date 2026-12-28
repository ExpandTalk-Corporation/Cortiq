import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { prerenderedPage, preloadPage } from "./prerenderedPage";

// No DOM here: scripts/a11y-check.mjs hydrates every built page in a browser and fails on a mismatch.
const Hello = () => <h1>Hello</h1>;

describe("prerenderedPage", () => {
  it("renders exactly the page, without a Suspense boundary, once preloaded", async () => {
    const Page = prerenderedPage("/a/", async () => Hello);
    await preloadPage("/a/");
    expect(renderToString(<Page />)).toBe(renderToString(<Hello />));
  });

  it("shows a loading status until the file has arrived", () => {
    const Page = prerenderedPage("/b/", () => new Promise(() => {}));
    expect(renderToString(<Page />)).toContain('role="status"');
  });

  it("loads once, tries again after a failure, and ignores unknown addresses", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(Hello);
    prerenderedPage("/c/", load);
    await expect(preloadPage("/c/")).rejects.toThrow("offline");
    await preloadPage("/c/");
    await preloadPage("/c/");
    expect(load).toHaveBeenCalledTimes(2);
    await expect(preloadPage("/dashboard/")).resolves.toBeUndefined();
  });
});
