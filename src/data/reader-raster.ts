const MAX_PIXELS = 16_777_216;
const IMAGE_BUDGET = 160 * 1048576;
const JPEG_DENSITY = 0.7;

export function pageCssSize(width: number, height: number) {
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

export function pageRasterSize(width: number, height: number, dpr: number, jpeg: boolean) {
  const { width: cssWidth, height: cssHeight } = pageCssSize(width, height);
  const density = Math.min(dpr || 1, Math.sqrt(MAX_PIXELS / (cssWidth * cssHeight))) * (jpeg ? JPEG_DENSITY : 1);
  const rasterWidth = Math.min(MAX_PIXELS, Math.max(1, Math.round(cssWidth * density)));
  // Rounding both axes can put a capped raster back over the limit.
  const rasterHeight = Math.min(Math.floor(MAX_PIXELS / rasterWidth), Math.max(1, Math.round(cssHeight * density)));
  return { width: rasterWidth, height: rasterHeight };
}

export class PageImageBudget {
  readonly #owned = new Map<string, number>();
  #bytes = 0;
  #jpeg = false;

  get jpeg(): boolean { return this.#jpeg; }

  add(url: string, bytes: number): void {
    this.#owned.set(url, bytes);
    this.#bytes += bytes;
  }

  remove(url: string): boolean {
    const bytes = this.#owned.get(url);
    if (bytes === undefined) return false;
    this.#bytes -= bytes;
    return this.#owned.delete(url);
  }

  decoded(): void {
    if (this.#bytes > IMAGE_BUDGET) this.#jpeg = true;
  }
}
