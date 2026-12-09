import {
  getDocument, GlobalWorkerOptions, TextLayer,
  type PDFDocumentLoadingTask, type PDFPageProxy, type RenderTask,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import 'pdfjs-dist/web/pdf_viewer.css';
import { toClientRect, toPageRect, type InkPoint, type PageRect } from './geometry';

GlobalWorkerOptions.workerSrc = workerUrl;

export type Highlight = { id: string; rects: PageRect[] };
export type Stroke = { id: string; points: InkPoint[] };

const svg = 'http://www.w3.org/2000/svg';

export class ReaderController {
  readonly #frame = document.createElement('div');
  readonly #page = document.createElement('div');
  readonly #overlay = document.createElementNS(svg, 'svg');
  readonly #highlightLayer = document.createElementNS(svg, 'g');
  readonly #inkLayer = document.createElementNS(svg, 'g');
  readonly #listeners = new AbortController();
  readonly #highlights: Highlight[] = [];
  readonly #strokes: Stroke[] = [];
  #base = new DOMRect();
  #loading: PDFDocumentLoadingTask | undefined;
  #pdfPage: PDFPageProxy | undefined;
  #rendering: RenderTask | undefined;
  #text: HTMLElement | undefined;
  #ink = false;
  #active: { id: number; stroke: Stroke; line: SVGPolylineElement } | undefined;

  constructor(host: HTMLElement) {
    host.style.overflow = 'auto';
    this.#frame.style.overflow = 'clip';
    this.#page.style.position = 'relative';
    this.#page.style.transformOrigin = '0 0';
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
    this.#frame.append(this.#page);
    host.append(this.#frame);

    const { signal } = this.#listeners;
    this.#page.addEventListener('pointerdown', (event) => {
      if (this.#active || !(event.pointerType === 'pen' ||
          (event.pointerType === 'mouse' && this.#ink && event.button === 0))) return;
      event.preventDefault();
      if (event.isTrusted) this.#page.setPointerCapture(event.pointerId);
      const stroke: Stroke = { id: String(this.#strokes.length), points: [] };
      const line = document.createElementNS(svg, 'polyline');
      line.dataset.stroke = stroke.id;
      this.#inkLayer.append(line);
      this.#strokes.push(stroke);
      this.#active = { id: event.pointerId, stroke, line };
      this.#addPoints(event);
    }, { signal });
    this.#page.addEventListener('pointermove', this.#addPoints, { signal });
    this.#page.addEventListener('pointerup', (event) => {
      this.#addPoints(event);
      if (event.pointerId === this.#active?.id) this.#active = undefined;
    }, { signal });
    this.#page.addEventListener('pointercancel', (event) => {
      if (event.pointerId === this.#active?.id) this.#active = undefined;
    }, { signal });
    // Safari can start a page gesture for the Pencil before the pointer drag ends.
    this.#page.addEventListener('touchstart', (event) => {
      if (Array.from(event.changedTouches).some((touch) => 'touchType' in touch && touch.touchType === 'stylus')) {
        event.preventDefault();
      }
    }, { passive: false, signal });
  }

  get highlights(): readonly Highlight[] { return this.#highlights; }
  get strokes(): readonly Stroke[] { return this.#strokes; }

  async load(src: string | ArrayBuffer): Promise<void> {
    this.#rendering?.cancel();
    this.#rendering = undefined;
    this.#pdfPage = undefined;
    this.#text = undefined;
    this.#active = undefined;
    this.#frame.hidden = true;
    const previous = this.#loading;
    const loading = getDocument(typeof src === 'string' ? { url: src } : { data: src });
    this.#loading = loading;
    const [pdf] = await Promise.all([loading.promise, previous?.destroy()]);
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const text = document.createElement('div');
    text.className = 'textLayer';
    await new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
    if (loading !== this.#loading) return;

    this.#base = new DOMRect(0, 0, viewport.width, viewport.height);
    this.#page.style.width = `${String(viewport.width)}px`;
    this.#page.style.height = `${String(viewport.height)}px`;
    this.#page.style.setProperty('--total-scale-factor', String(viewport.userUnit));
    this.#page.style.setProperty('--scale-round-x', '1px');
    this.#page.style.setProperty('--scale-round-y', '1px');
    this.#overlay.setAttribute('viewBox', `0 0 ${String(viewport.width)} ${String(viewport.height)}`);
    this.#highlights.length = 0;
    this.#strokes.length = 0;
    this.#highlightLayer.replaceChildren();
    this.#inkLayer.replaceChildren();
    this.#page.replaceChildren(text, this.#overlay);
    this.#text = text;
    this.#pdfPage = page;
    await this.setZoom(1);
  }

  async setZoom(scale: number): Promise<void> {
    if (!this.#pdfPage) return;
    this.#rendering?.cancel();
    const viewport = this.#pdfPage.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const rendering = this.#pdfPage.render({ canvas, viewport });
    this.#rendering = rendering;
    try {
      await rendering.promise;
    } catch (error) {
      if (rendering !== this.#rendering) return;
      throw error;
    }
    if (rendering !== this.#rendering) return;
    this.#rendering = undefined;
    this.#page.querySelector('canvas')?.remove();
    this.#page.prepend(canvas);
    this.#frame.style.width = `${String(viewport.width)}px`;
    this.#frame.style.height = `${String(viewport.height)}px`;
    // Scale the same text and marks together while replacing the canvas at the new resolution.
    this.#page.style.transform = `scale(${String(scale)})`;
    this.#frame.hidden = false;
  }

  highlightSelection(): Highlight | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !this.#text?.contains(selection.anchorNode) ||
        !this.#text.contains(selection.focusNode)) return null;
    const page = this.#page.getBoundingClientRect();
    const range = selection.getRangeAt(0);
    const rects: PageRect[] = [];
    for (const span of this.#text.querySelectorAll('span')) {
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
    this.#rendering?.cancel();
    this.#rendering = undefined;
    this.#pdfPage = undefined;
    void this.#loading?.destroy().catch(console.error);
    this.#loading = undefined;
    this.#frame.remove();
  }

  #addPoints = (event: PointerEvent) => {
    const active = this.#active;
    if (!active || active.id !== event.pointerId) return;
    const page = this.#page.getBoundingClientRect();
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
