import { afterEach, describe, expect, it, vi } from "vitest";
import { failOpen } from "@/lib/fail-open";

// failOpen is used by pages and components, not only the club layout, so its log line names the read by its label
// alone. A "club layout:" prefix sent people to the wrong file.
describe("failOpen log line", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs '<label> read failed' with the error and returns the fallback", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("zone read failed");
    const result = await failOpen("time zone", () => Promise.reject(failure), "America/Los_Angeles");
    expect(result).toBe("America/Los_Angeles");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("time zone read failed", failure);
    expect(String(spy.mock.calls[0][0])).not.toContain("club layout");
  });

  it("does not log when the read succeeds", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await failOpen("time zone", async () => "America/Chicago", "America/Los_Angeles")).toBe("America/Chicago");
    expect(spy).not.toHaveBeenCalled();
  });
});
