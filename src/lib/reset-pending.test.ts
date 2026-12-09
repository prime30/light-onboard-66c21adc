import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearResetPending, isResetPending, markResetRequested } from "./reset-pending";

function fakeStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

describe("reset requested in this browser", () => {
  let storage: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    storage = fakeStorage();
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("matches the same email in any case", () => {
    markResetRequested("Hamblen@Example.com ");
    expect(isResetPending("hamblen@example.com")).toBe(true);
  });

  it("does not match another email", () => {
    markResetRequested("a@example.com");
    expect(isResetPending("b@example.com")).toBe(false);
  });

  it("expires after an hour and removes the note", () => {
    const t = Date.now();
    markResetRequested("a@example.com", t);
    expect(isResetPending("a@example.com", t + 59 * 60 * 1000)).toBe(true);
    expect(isResetPending("a@example.com", t + 61 * 60 * 1000)).toBe(false);
    expect(storage.items.size).toBe(0);
  });

  it("is gone after clearing", () => {
    markResetRequested("a@example.com");
    clearResetPending();
    expect(isResetPending("a@example.com")).toBe(false);
  });

  it("ignores a damaged note", () => {
    storage.setItem("dd:reset-requested", "{not json");
    expect(isResetPending("a@example.com")).toBe(false);
  });

  it("returns false when storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    });
    expect(() => markResetRequested("a@example.com")).not.toThrow();
    expect(isResetPending("a@example.com")).toBe(false);
    expect(() => clearResetPending()).not.toThrow();
  });
});
