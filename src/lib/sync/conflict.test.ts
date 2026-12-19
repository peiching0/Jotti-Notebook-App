import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  applyWrite,
  resolveKeepBoth,
  resolveKeepLocal,
  resolveKeepRemote,
  type Conflict,
  type VersionedContent,
  type WriteOutcome,
} from "./conflict";

function deepFreeze<V>(value: V): V {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function expectConflict(outcome: WriteOutcome<string>): Conflict<string> {
  expect(outcome.kind).toBe("conflict");
  if (outcome.kind !== "conflict") throw new Error("expected conflict");
  return outcome.conflict;
}

function expectApplied(outcome: WriteOutcome<string>): VersionedContent<string> {
  expect(outcome.kind).toBe("applied");
  if (outcome.kind !== "applied") throw new Error("expected applied");
  return outcome.server;
}

const versionArb = fc.nat({ max: 1_000_000 });
const contentArb = fc.string({ maxLength: 40 });

const conflictArb = fc
  .tuple(versionArb, contentArb, versionArb, contentArb)
  .map(([serverVersion, serverContent, baseOffset, local]) => ({
    serverVersion,
    serverContent,
    baseVersion: serverVersion + 1 + baseOffset,
    local,
  }));

function makeConflict(c: {
  serverVersion: number;
  serverContent: string;
  baseVersion: number;
  local: string;
}): Conflict<string> {
  return {
    baseVersion: c.baseVersion,
    local: c.local,
    remote: { version: c.serverVersion, content: c.serverContent },
  };
}

// Feature: student-digital-notebook, Property 15: Conflict retention
// Validates: Requirements 9.7
describe("Property 15: Conflict retention", () => {
  it("second edit from the same base is flagged as a conflict and both edits are retained (A then B)", () => {
    fc.assert(
      fc.property(versionArb, contentArb, contentArb, contentArb, (base, baseContent, a, b) => {
        const start = deepFreeze<VersionedContent<string>>({ version: base, content: baseContent });
        const first = expectApplied(applyWrite(start, deepFreeze({ baseVersion: base, content: a })));
        const afterA = JSON.stringify(first);
        const conflict = expectConflict(
          applyWrite(first, deepFreeze({ baseVersion: base, content: b }))
        );

        expect(conflict.local).toBe(b);
        expect(conflict.remote).toEqual(first);
        expect(conflict.remote.content).toBe(a);
        expect(conflict.baseVersion).toBe(base);
        // B did not overwrite A: server state is unchanged after the conflict.
        expect(JSON.stringify(first)).toBe(afterA);
      })
    );
  });

  it("second edit from the same base is flagged as a conflict and both edits are retained (B then A)", () => {
    fc.assert(
      fc.property(versionArb, contentArb, contentArb, contentArb, (base, baseContent, a, b) => {
        const start = deepFreeze<VersionedContent<string>>({ version: base, content: baseContent });
        const first = expectApplied(applyWrite(start, deepFreeze({ baseVersion: base, content: b })));
        const afterB = JSON.stringify(first);
        const conflict = expectConflict(
          applyWrite(first, deepFreeze({ baseVersion: base, content: a }))
        );

        expect(conflict.local).toBe(a);
        expect(conflict.remote).toEqual(first);
        expect(conflict.remote.content).toBe(b);
        expect(JSON.stringify(first)).toBe(afterB);
      })
    );
  });
});

describe("applyWrite", () => {
  it("applies a write based on the current version and bumps the version by exactly 1", () => {
    fc.assert(
      fc.property(versionArb, contentArb, contentArb, (version, content, next) => {
        const server = deepFreeze<VersionedContent<string>>({ version, content });
        const result = expectApplied(applyWrite(server, deepFreeze({ baseVersion: version, content: next })));
        expect(result.version).toBe(version + 1);
        expect(result.content).toBe(next);
        expect(server).toEqual({ version, content });
      })
    );
  });

  it("conflicts on any other base version and leaves the server unchanged", () => {
    fc.assert(
      fc.property(
        versionArb,
        contentArb,
        contentArb,
        fc.integer({ min: -1000, max: 1000 }).filter((d) => d !== 0),
        (version, content, next, delta) => {
          const server = deepFreeze<VersionedContent<string>>({ version, content });
          const before = JSON.stringify(server);
          const write = deepFreeze({ baseVersion: version + delta, content: next });
          const conflict = expectConflict(applyWrite(server, write));
          expect(JSON.stringify(server)).toBe(before);
          expect(server).toEqual({ version, content });
          expect(conflict.baseVersion).toBe(version + delta);
          expect(conflict.local).toBe(next);
          expect(conflict.remote).toEqual({ version, content });
        }
      )
    );
  });
});

describe("conflict resolution", () => {
  it("keep both: copy is the local content and current equals the remote", () => {
    fc.assert(
      fc.property(conflictArb, (c) => {
        const conflict = deepFreeze(makeConflict(c));
        const result = resolveKeepBoth(conflict);
        expect(result.copy).toBe(conflict.local);
        expect(result.current).toEqual(conflict.remote);
      })
    );
  });

  it("keep local: write is based on the remote version and can be applied", () => {
    fc.assert(
      fc.property(conflictArb, (c) => {
        const conflict = deepFreeze(makeConflict(c));
        const write = resolveKeepLocal(conflict);
        expect(write.baseVersion).toBe(conflict.remote.version);
        expect(write.content).toBe(conflict.local);

        const server = expectApplied(applyWrite(conflict.remote, write));
        expect(server).toEqual({
          version: conflict.remote.version + 1,
          content: conflict.local,
        });
      })
    );
  });

  it("keep remote: returns the remote version", () => {
    fc.assert(
      fc.property(conflictArb, (c) => {
        const conflict = deepFreeze(makeConflict(c));
        expect(resolveKeepRemote(conflict)).toEqual(conflict.remote);
      })
    );
  });

  it("does not mutate the conflict", () => {
    fc.assert(
      fc.property(conflictArb, (c) => {
        const conflict = makeConflict(c);
        const before = JSON.stringify(conflict);
        resolveKeepLocal(conflict);
        resolveKeepRemote(conflict);
        resolveKeepBoth(conflict);
        expect(JSON.stringify(conflict)).toBe(before);
      })
    );
  });
});
