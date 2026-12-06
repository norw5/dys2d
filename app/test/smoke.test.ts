import { describe, expect, it } from "vitest";
import { DEFAULT_SERVER_URL } from "@/App";
import { DEV_ENV } from "virtual:dys-dev-env";

describe("workspace bootstrap", () => {
  it("targets the verified public Dysnomia game server by default", () => {
    expect(DEFAULT_SERVER_URL).toBe("wss://game.enterdysnomia.com");
  });

  it("exposes dev-only secret channel without VITE_ prefixes", () => {
    expect(typeof DEV_ENV).toBe("object");
    for (const key of Object.keys(DEV_ENV)) {
      expect(key.startsWith("VITE_")).toBe(false);
    }
  });
});
