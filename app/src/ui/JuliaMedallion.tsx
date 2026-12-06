import { useEffect, useRef } from "react";
import type { DeepFieldParams } from "@/world/deepField";
import { bakeJuliaCanvas } from "@/render/terrainBaker";

interface JuliaMedallionProps {
  readonly params: DeepFieldParams;
  readonly size?: number;
  readonly className?: string;
}

/**
 * Miniature procedural pixel-art Julia set emblem drawn onto a crisp nearest-
 * neighbor canvas for the Territory Crest pill and Cinematic Arrival Banner.
 */
export function JuliaMedallion({ params, size = 36, className }: JuliaMedallionProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const dest = canvasRef.current;
    if (!dest) return;
    const baked = bakeJuliaCanvas(params, { size, circularMask: true });
    const ctx = dest.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(baked, 0, 0);
  }, [params, size]);

  return (
    <canvas
      ref={canvasRef}
      width={size}
      height={size}
      className={className ? `julia-medallion ${className}` : "julia-medallion"}
      aria-hidden="true"
    />
  );
}
