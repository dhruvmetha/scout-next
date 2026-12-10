import {
  getDocument, GlobalWorkerOptions, TextLayer,
  type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import { PageImageBudget, pageCssSize, pageRasterSize } from '../../data/reader-raster';
import { toClientRect, toPageRect, type InkPoint, type PageRect } from './geometry';

GlobalWorkerOptions.workerSrc = workerUrl;

export type Highlight = { id: string; rects: PageRect[] };
export type Stroke = { id: string; points: InkPoint[] };

const svg = 'http://www.w3.org/2000/svg';
const DRAW_MARGIN = 900;
const DRAW_SLOTS = 2;
type Pixels = HTMLCanvasElement | HTMLImageElement;
type PageDraw = PromiseWithResolvers<undefined> & { page: ReaderPage; abort: AbortController };
type ReaderPage = {
  number: number;
  pdf: PDFPageProxy | undefined;
  frame: HTMLElement;
  host: HTMLElement;
  viewport: ReturnType<PDFPageProxy['getViewport']>;
  draw: PageDraw | undefined;
  drawn: boolean;
  pixels: Pixels | undefined;
  text: TextLayer | undefined;
  textReady: boolean;
};

export class ReaderController {
  readonly #frame = document.createElement('div');
  readonly #overlay = document.createElementNS(svg, 'svg');
  readonly #highlightLayer = document.createElementNS(svg, 'g');
  readonly #inkLayer = document.createElementNS(svg, 'g');
  readonly #listeners = new AbortController();
  readonly #highlights: Highlight[] = [];
  readonly #strokes: Stroke[] = [];
  readonly #host: HTMLElement;
  readonly #observer: IntersectionObserver;
  readonly #drawQueue: { draw: PageDraw; pdfPage: PDFPageProxy }[] = [];
  #activeDraws = 0;
  #pages: ReaderPage[] = [];
  #fingerprint: string | undefined;
  #imageBudget = new PageImageBudget();
  #scale = 1;
  #base = new DOMRect();
  #loading: PDFDocumentLoadingTask | undefined;
  #document: PDFDocumentProxy | undefined;
  #ink = false;
  #active: { id: number; stroke: Stroke; line: SVGPolylineElement } | undefined;

  constructor(host: HTMLElement, session?: AbortSignal) {
    this.#host = host;
    host.style.overflow = 'auto';
    this.#observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting || !(target instanceof HTMLElement)) continue;
        const page = this.#pages[Number(target.dataset.page) - 1];
        if (page?.frame === target) void this.#draw(page).catch(console.error);
      }
    }, { root: host, rootMargin: `${String(DRAW_MARGIN)}px 0px` });
    this.#overlay.style.position = 'absolute';
    this.#overlay.style.inset = '0';
    this.#overlay.style.width = '100%';
    this.#overlay.style.height = '100%';
    this.#overlay.style.pointerEvents = 'none';
    this.#overlay.setAttribute('aria-hidden', 'true');
    this.#highlightLayer.setAttribute('fill', 'var(--color-selected)');
    this.#inkLayer.setAttribute('fill', 'none');
    this.#inkLayer.setAttribute('stroke', 'var(--color-accent)');
    this.#inkLayer.setAttribute('stroke-width', '2');
    this.#inkLayer.setAttribute('stroke-linecap', 'round');
    this.#inkLayer.setAttribute('stroke-linejoin', 'round');
    this.#overlay.append(this.#highlightLayer, this.#inkLayer);
    host.append(this.#frame);

    const { signal } = this.#listeners;
    this.#frame.addEventListener('pointerdown', (event) => {
      const page = this.pageHost(1);
      if (!page || !event.composedPath().includes(page) || this.#active || !(event.pointerType === 'pen' ||
          (event.pointerType === 'mouse' && this.#ink && event.button === 0))) return;
      event.preventDefault();
      if (event.isTrusted) page.setPointerCapture(event.pointerId);
      const stroke: Stroke = { id: String(this.#strokes.length), points: [] };
      const line = document.createElementNS(svg, 'polyline');
      line.dataset.stroke = stroke.id;
      this.#inkLayer.append(line);
      this.#strokes.push(stroke);
      this.#active = { id: event.pointerId, stroke, line };
      this.#addPoints(event);
    }, { signal });
    this.#frame.addEventListener('pointermove', this.#addPoints, { signal });
    this.#frame.addEventListener('pointerup', (event) => {
      this.#addPoints(event);
      if (event.pointerId === this.#active?.id) this.#active = undefined;
    }, { signal });
    this.#frame.addEventListener('pointercancel', (event) => {
      if (event.pointerId === this.#active?.id) this.#active = undefined;
    }, { signal });
    // Safari can start a page gesture for the Pencil before the pointer drag ends.
    this.#frame.addEventListener('touchstart', (event) => {
      const page = this.pageHost(1);
      if (page && event.composedPath().includes(page) &&
          Array.from(event.changedTouches).some((touch) => 'touchType' in touch && touch.touchType === 'stylus')) {
        event.preventDefault();
      }
    }, { passive: false, signal });
    if (session?.aborted) this.destroy();
    else session?.addEventListener('abort', () => { this.destroy(); }, { once: true, signal });
  }

  get highlights(): readonly Highlight[] { return this.#highlights; }
  get strokes(): readonly Stroke[] { return this.#strokes; }
  get pageCount(): number { return this.#pages.length; }
  get fingerprint(): string | undefined { return this.#fingerprint; }

  pageHost(page: number): HTMLElement | undefined {
    return this.#pages[page - 1]?.host;
  }

  getPosition(): number {
    const top = this.#host.getBoundingClientRect().top + this.#host.clientTop;
    let position = 1;
    for (const [index, page] of this.#pages.entries()) {
      const bounds = page.frame.getBoundingClientRect();
      if (bounds.top > top + 1 || bounds.height === 0) break;
      const fraction = Math.min(0.999, Math.max(0, (top - bounds.top) / bounds.height));
      position = index + 1 + fraction;
    }
    return Number(position.toFixed(4));
  }

  async load(src: string | ArrayBuffer): Promise<void> {
    if (this.#listeners.signal.aborted) return;
    const previous = this.#clear();
    const loading = getDocument(typeof src === 'string' ? { url: src } : { data: src });
    this.#loading = loading;
    try {
      const [pdf] = await Promise.all([loading.promise, previous]);
      if (loading !== this.#loading) return;
      const firstPage = await pdf.getPage(1);
      if (loading !== this.#loading) return;
      this.#document = pdf;
      this.#fingerprint = pdf.fingerprints[0] ?? undefined;
      const viewport = firstPage.getViewport({ scale: 1 });
      this.#pages = Array.from({ length: pdf.numPages }, (_, index) => {
        const frame = document.createElement('div');
        const host = document.createElement('div');
        frame.dataset.page = String(index + 1);
        frame.style.overflow = 'clip';
        host.style.position = 'relative';
        host.style.transformOrigin = '0 0';
        host.style.setProperty('--scale-round-x', '1px');
        host.style.setProperty('--scale-round-y', '1px');
        frame.append(host);
        return {
          number: index + 1, pdf: index === 0 ? firstPage : undefined, viewport, frame, host,
          draw: undefined, drawn: false, pixels: undefined, text: undefined, textReady: false,
        };
      });
      const first = this.#pages[0];
      if (!first) return;
      const { width, height } = viewport;
      this.#base = new DOMRect(0, 0, width, height);
      this.#overlay.setAttribute('viewBox', `0 0 ${String(width)} ${String(height)}`);
      first.host.append(this.#overlay);
      this.#frame.replaceChildren(...this.#pages.map(({ frame }) => frame));
      this.#host.scrollTop = 0;
      this.#host.scrollLeft = 0;
      this.#layout(1);
      await this.#draw(first);
    } catch (error) {
      if (loading !== this.#loading) return;
      await this.#clear();
      throw error;
    }
  }

  async setZoom(scale: number): Promise<void> {
    const current = this.#pages[Math.floor(this.getPosition()) - 1];
    if (!current) return;
    if (scale !== this.#scale) {
      for (const page of this.#pages) {
        page.draw?.abort.abort();
        page.draw = undefined;
        page.text?.cancel();
        page.text = undefined;
        page.drawn = false;
      }
      this.#layout(scale);
    }
    await this.#draw(current);
  }

  #layout(scale: number): void {
    this.#scale = scale;
    this.#observer.disconnect();
    for (const page of this.#pages) {
      this.#sizePage(page);
      this.#observer.observe(page.frame);
    }
  }

  #sizePage({ frame, host, viewport }: ReaderPage): void {
    const { width, height } = pageCssSize(viewport.width * this.#scale, viewport.height * this.#scale);
    frame.style.width = `${String(width)}px`;
    frame.style.height = `${String(height)}px`;
    host.style.width = `${String(viewport.width)}px`;
    host.style.height = `${String(viewport.height)}px`;
    host.style.setProperty('--total-scale-factor', String(viewport.userUnit));
    host.style.transform = `scale(${String(width / viewport.width)}, ${String(height / viewport.height)})`;
  }

  #draw(page: ReaderPage): Promise<void> {
    if (page.draw) return page.draw.promise;
    if (page.drawn || !this.#document) return Promise.resolve();
    const draw = { page, abort: new AbortController(), ...Promise.withResolvers<undefined>() };
    page.draw = draw;
    const { signal } = draw.abort;
    void Promise.resolve(page.pdf ?? this.#document.getPage(page.number)).then((pdfPage) => {
      signal.throwIfAborted();
      if (!page.pdf) {
        page.viewport = pdfPage.getViewport({ scale: 1 });
        page.pdf = pdfPage;
        this.#sizePage(page);
      }
      this.#drawQueue.push({ draw, pdfPage });
      void this.#drawNext();
    }).catch((error: unknown) => {
      if (page.draw === draw) page.draw = undefined;
      if (signal.aborted) draw.resolve(undefined);
      else draw.reject(error);
    });
    return draw.promise;
  }

  async #drawNext(): Promise<void> {
    if (this.#activeDraws >= DRAW_SLOTS) return;
    const next = this.#drawQueue.shift();
    if (!next) return;
    const { draw, pdfPage } = next;
    const { page, abort: { signal } } = draw;
    this.#activeDraws++;
    try {
      signal.throwIfAborted();
      const reader = this.#host.getBoundingClientRect();
      const bounds = page.frame.getBoundingClientRect();
      if (bounds.top > reader.bottom + DRAW_MARGIN || bounds.bottom < reader.top - DRAW_MARGIN) {
        draw.resolve(undefined);
        return;
      }

      const viewport = pdfPage.getViewport({ scale: this.#scale });
      const jpeg = this.#imageBudget.jpeg;
      const { width, height } = pageRasterSize(viewport.width, viewport.height, window.devicePixelRatio, jpeg);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      let rendering: RenderTask | undefined;
      let image: HTMLImageElement | undefined;
      const cancel = () => {
        rendering?.cancel();
        this.#free(canvas);
        if (image) this.#free(image);
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const transform = [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0];
        rendering = pdfPage.render({ canvas, viewport, transform });
        await rendering.promise;
        rendering = undefined;
        signal.throwIfAborted();

        try {
          const blob = await new Promise<Blob | null>((resolve) => {
            canvas.toBlob(resolve, jpeg ? 'image/jpeg' : 'image/png', 0.85);
          });
          signal.throwIfAborted();
          if (blob) {
            image = new Image();
            image.alt = '';
            image.draggable = false;
            const url = URL.createObjectURL(blob);
            this.#imageBudget.add(url, blob.size);
            image.src = url;
            await image.decode();
          }
        } catch {
          if (image) this.#free(image);
          image = undefined;
        }
        signal.throwIfAborted();
        if (image) {
          this.#imageBudget.decoded();
          this.#free(canvas);
        }
        const pixels = image ?? canvas;
        pixels.style.display = 'block';
        pixels.style.width = '100%';
        pixels.style.height = '100%';
        if (page.pixels) this.#free(page.pixels);
        page.pixels = pixels;
        page.drawn = true;
        page.host.prepend(pixels);

        if (!page.textReady && !page.text) {
          const container = document.createElement('div');
          container.className = 'textLayer';
          const text = new TextLayer({ textContentSource: pdfPage.streamTextContent(), container, viewport: page.viewport });
          page.text = text;
          void text.render().then(() => {
            if (page.text !== text) return;
            page.textReady = true;
            pixels.after(container);
          }).catch(() => undefined).finally(() => {
            if (page.text === text) page.text = undefined;
          });
        }
      } finally {
        signal.removeEventListener('abort', cancel);
        if (page.pixels !== canvas && canvas.width) this.#free(canvas);
        if (image && page.pixels !== image) this.#free(image);
      }
    } catch (error) {
      if (!signal.aborted) {
        draw.reject(error);
        return;
      }
    } finally {
      if (page.draw === draw) page.draw = undefined;
      this.#activeDraws--;
      queueMicrotask(() => { void this.#drawNext(); });
    }
    draw.resolve(undefined);
  }

  #free(pixels: Pixels): void {
    if (pixels instanceof HTMLCanvasElement) {
      pixels.width = pixels.height = 0;
    } else if (pixels.hasAttribute('src')) {
      if (this.#imageBudget.remove(pixels.src)) URL.revokeObjectURL(pixels.src);
      pixels.removeAttribute('src');
    }
    pixels.remove();
  }

  highlightSelection(): Highlight | null {
    const selection = window.getSelection();
    const host = this.pageHost(1);
    const text = host?.querySelector('.textLayer');
    if (!host || !selection || selection.isCollapsed || !text?.contains(selection.anchorNode) ||
        !text.contains(selection.focusNode)) return null;
    const page = host.getBoundingClientRect();
    const range = selection.getRangeAt(0);
    const rects: PageRect[] = [];
    for (const span of text.querySelectorAll('span')) {
      const node = span.firstChild;
      if (!(node instanceof Text) || !range.intersectsNode(node)) continue;
      const start = range.startContainer === node ? range.startOffset : 0;
      const end = range.endContainer === node ? range.endOffset : node.length;
      if (start === end) continue;
      // The browser's glyph box can differ from the visible line box for a whole text run.
      let bounds = span.getBoundingClientRect();
      if (start !== 0 || end !== node.length) {
        const part = new Range();
        part.setStart(node, start);
        part.setEnd(node, end);
        bounds = part.getBoundingClientRect();
      }
      const x = Math.max(bounds.left, page.left);
      const y = Math.max(bounds.top, page.top);
      const w = Math.min(bounds.right, page.right) - x;
      const h = Math.min(bounds.bottom, page.bottom) - y;
      if (w > 0 && h > 0) rects.push(toPageRect(new DOMRect(x, y, w, h), page));
    }
    if (rects.length === 0) return null;
    const highlight = { id: String(this.#highlights.length), rects };
    this.#highlights.push(highlight);
    for (const rect of rects) {
      const { x, y, width, height } = toClientRect(rect, this.#base);
      const mark = document.createElementNS(svg, 'rect');
      mark.dataset.highlight = highlight.id;
      mark.setAttribute('x', String(x));
      mark.setAttribute('y', String(y));
      mark.setAttribute('width', String(width));
      mark.setAttribute('height', String(height));
      this.#highlightLayer.append(mark);
    }
    selection.removeAllRanges();
    return highlight;
  }

  setInk(on: boolean): void { this.#ink = on; }

  destroy(): void {
    this.#listeners.abort();
    void this.#clear().catch(console.error);
    this.#frame.remove();
  }

  async #clear(): Promise<void> {
    const loading = this.#loading;
    this.#loading = undefined;
    this.#document = undefined;
    this.#observer.disconnect();
    const selection = window.getSelection();
    for (const page of this.#pages) {
      page.draw?.abort.abort();
      page.text?.cancel();
      page.text = undefined;
      if (page.pixels) this.#free(page.pixels);
      if (selection && (page.host.contains(selection.anchorNode) || page.host.contains(selection.focusNode))) {
        selection.removeAllRanges();
      }
      page.host.replaceChildren();
    }
    this.#pages = [];
    this.#fingerprint = undefined;
    this.#imageBudget = new PageImageBudget();
    this.#active = undefined;
    this.#highlights.length = 0;
    this.#strokes.length = 0;
    this.#highlightLayer.replaceChildren();
    this.#inkLayer.replaceChildren();
    this.#frame.replaceChildren();
    await loading?.destroy();
  }

  #addPoints = (event: PointerEvent) => {
    const active = this.#active;
    const host = this.pageHost(1);
    if (!active || active.id !== event.pointerId || !host || !event.composedPath().includes(host)) return;
    const page = host.getBoundingClientRect();
    const samples = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
    for (const sample of samples.length ? samples : [event]) {
      const x = Math.min(1, Math.max(0, (sample.clientX - page.x) / page.width));
      const y = Math.min(1, Math.max(0, (sample.clientY - page.y) / page.height));
      active.stroke.points.push({ x, y, p: sample.pressure });
      const point = this.#overlay.createSVGPoint();
      point.x = x * this.#base.width;
      point.y = y * this.#base.height;
      active.line.points.appendItem(point);
    }
  };
}
