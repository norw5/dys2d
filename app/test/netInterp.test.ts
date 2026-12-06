import { describe, expect, it } from "vitest";
import { TAU } from "@/world/deepField";
import { NetInterp, angleDifference, lerpAngle } from "@/net/interp";
import { NetProto } from "@/net/proto";

describe("NetInterp jitter buffer & clock unwrap", () => {
  it("interpolates 150 ms in the past, extrapolates up to 250 ms, then holds", () => {
    const itBuf = new NetInterp();
    expect(itBuf.sample(0)).toBeNull();
    expect(itBuf.hasData()).toBe(false);

    // Sender clock starts near u16 wrap (65500); 10 Hz moving +1 m/snap along +X
    for (let i = 0; i < 10; i++) {
      itBuf.push(
        (65500 + i * 100) & 0xffff,
        { x: i, y: 0, z: 0 },
        0.1 * i,
        NetProto.F_ON_FLOOR,
        0,
        1000.0 + i * 100.0,
      );
    }

    const s = itBuf.sample(1000.0 + 500.0 + NetInterp.DELAY_MS);
    expect(s).not.toBeNull();
    expect(Math.abs(s!.pos.x - 5.0)).toBeLessThan(0.01);

    const mid = itBuf.sample(1000.0 + 550.0 + NetInterp.DELAY_MS);
    expect(Math.abs(mid!.pos.x - 5.5)).toBeLessThan(0.01);
    expect(Math.abs(mid!.yaw - 0.55)).toBeLessThan(0.001);
    expect(Math.abs(mid!.vel.x - 10.0)).toBeLessThan(0.01);

    // Extrapolates 100 ms past newest snapshot
    const ex = itBuf.sample(1000.0 + 900.0 + 100.0 + NetInterp.DELAY_MS);
    expect(Math.abs(ex!.pos.x - 10.0)).toBeLessThan(0.01);

    // Past MAX_EXTRAP_MS (250 ms), holds position with zero velocity
    const hold = itBuf.sample(1000.0 + 900.0 + 2000.0);
    expect(Math.abs(hold!.pos.x - (9.0 + NetInterp.MAX_EXTRAP_MS / 100.0))).toBeLessThan(0.01);
    expect(hold!.vel).toEqual({ x: 0, y: 0, z: 0 });

    // One out-of-order (older) snapshot is dropped
    itBuf.push((65500 + 300) & 0xffff, { x: -50, y: 0, z: 0 }, 0, 0, 0, 2000.0);
    const afterLate = itBuf.sample(1000.0 + 900.0 + NetInterp.DELAY_MS);
    expect(Math.abs(afterLate!.pos.x - 9.0)).toBeLessThan(0.01);
  });

  it("tracks sender timeline smoothly despite arrival jitter", () => {
    const itBuf = new NetInterp();
    const jitter = [0, 60, 10, 40, 0, 55, 20, 0, 35, 5];
    for (let i = 0; i < 10; i++) {
      itBuf.push(i * 100, { x: i, y: 0, z: 0 }, 0, 0, 0, 5000.0 + i * 100.0 + jitter[i]!);
    }
    const s = itBuf.sample(5000.0 + 450.0 + NetInterp.DELAY_MS);
    expect(Math.abs(s!.pos.x - 4.5)).toBeLessThan(0.01);
  });

  it("resyncs after 3 stale packets following a long (>33 s) stall", () => {
    const itBuf = new NetInterp();
    for (let i = 0; i < 5; i++) {
      itBuf.push(1000 + i * 100, { x: i, y: 0, z: 0 }, 0, 0, 0, 1000.0 + i * 100.0);
    }
    const t0 = 41400; // > 0x8000 ahead on u16 clock
    for (let i = 0; i < 5; i++) {
      itBuf.push((t0 + i * 100) & 0xffff, { x: 100 + i, y: 0, z: 0 }, 0, 0, 0, 41400.0 + i * 100.0);
    }
    const s = itBuf.sample(41400.0 + 400.0 + NetInterp.DELAY_MS);
    expect(s).not.toBeNull();
    expect(s!.pos.x).toBeGreaterThan(100.0);

    // Single late packet is still dropped
    itBuf.push((t0 + 100) & 0xffff, { x: -50, y: 0, z: 0 }, 0, 0, 0, 41900.0);
    const afterLate = itBuf.sample(41400.0 + 400.0 + NetInterp.DELAY_MS);
    expect(Math.abs(afterLate!.pos.x - 104.0)).toBeLessThan(0.01);
  });

  it("snaps cleanly on >25 m teleports instead of sliding across the map", () => {
    const itBuf = new NetInterp();
    itBuf.push(0, { x: 0, y: 0, z: 0 }, 0, 0, 0, 0.0);
    itBuf.push(100, { x: 500, y: 0, z: 0 }, 0, 0, 0, 100.0);
    const s = itBuf.sample(100.0 + NetInterp.DELAY_MS + 30.0);
    expect(Math.abs(s!.pos.x - 500.0)).toBeLessThan(0.01);
  });

  it("interpolates yaw along the shortest arc across the 0 / 2π wrap", () => {
    expect(Math.abs(angleDifference(TAU - 0.1, 0.1) - 0.2)).toBeLessThan(1e-9);
    const mid = lerpAngle(TAU - 0.1, 0.1, 0.5);
    expect(Math.abs(angleDifference(mid, 0))).toBeLessThan(1e-9);
  });
});
