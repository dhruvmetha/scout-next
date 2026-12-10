import { getDocument, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { ReaderController } from '../../src/platform/reader/controller';
import alignmentPdf from '../spike/fixture.pdf?url';
import numberedPdf from './reader-pages.pdf?url';

let host: HTMLElement;
let reader: ReaderController;
let session: AbortController;
let renders: { page: number; canvas: HTMLCanvasElement }[];
let made: string[];
let revoked: string[];

beforeEach(async () => {
  vi.stubGlobal('devicePixelRatio', 2);
  host = document.createElement('main');
  host.style.width = '280px';
  host.style.height = '180px';
  document.body.append(host);
  session = new AbortController();
  reader = new ReaderController(host, session.signal);

  renders = [];
  const loading = getDocument({ url: alignmentPdf });
  try {
    const page = await (await loading.promise).getPage(1);
    const prototype: unknown = Object.getPrototypeOf(page);
    if (!prototype || typeof prototype !== 'object') throw new Error('Expected the PDF.js page prototype');
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'render');
    const render: unknown = descriptor?.value;
    if (!descriptor || typeof render !== 'function') throw new Error('Expected the PDF.js render method');
    Object.defineProperty(prototype, 'render', { value(this: PDFPageProxy, params: Parameters<PDFPageProxy['render']>[0]) {
      const canvas = params.canvas ?? params.canvasContext?.canvas;
      if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Expected a drawing canvas');
      renders.push({ page: this.pageNumber, canvas });
      const result: unknown = Reflect.apply(render, this, [params]);
      return result;
    } });
    onTestFinished(() => { Object.defineProperty(prototype, 'render', descriptor); });
  } finally {
    await loading.destroy();
  }

  made = [];
  revoked = [];
  const createObjectURL = URL.createObjectURL.bind(URL);
  const revokeObjectURL = URL.revokeObjectURL.bind(URL);
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = createObjectURL(blob);
    if (blob instanceof Blob && blob.type.startsWith('image/')) made.push(url);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
    revoked.push(url);
    revokeObjectURL(url);
  });
});

afterEach(() => {
  reader.destroy();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('keeps each of 40 first draws sharp, printed and selectable through a round trip', async () => {
  await reader.load(numberedPdf);
  const pages = host.querySelectorAll<HTMLElement>('[data-page]');
  expect(pages).toHaveLength(40);
  expect(reader.pageCount).toBe(40);
  expect(reader.fingerprint).toBeTruthy();
  expect(reader.getPosition()).toBe(1);

  await expect.poll(() => reader.pageHost(4)?.querySelector('img')).toBeTruthy();
  expect(renders.map(({ page }) => page)).not.toContain(5);
  host.scrollTop = 21;
  await expect.poll(() => reader.pageHost(5)?.querySelector('img')).toBeTruthy();

  for (const page of [...pages, ...Array.from(pages).reverse()]) {
    host.scrollTop += page.getBoundingClientRect().top - host.getBoundingClientRect().top;
    await expect.poll(() => page.querySelector('img')).toBeTruthy();
  }

  expect(renders.map(({ page }) => page).sort((a, b) => a - b)).toEqual(
    Array.from({ length: 40 }, (_, index) => index + 1),
  );
  expect(renders.filter(({ canvas }) => canvas.width || canvas.height)).toHaveLength(0);
  const sample = document.createElement('canvas');
  sample.width = 480;
  sample.height = 640;
  const pixels = sample.getContext('2d');
  if (!pixels) throw new Error('Expected a pixel sampling context');
  for (const [index, page] of Array.from(pages).entries()) {
    const image = page.querySelector('img');
    if (!image) throw new Error('Expected a retained image');
    const [width, height] = index === 1 ? [200, 320] : [240, 260];
    expect([page.offsetWidth, page.offsetHeight]).toEqual([width, height]);
    expect([image.naturalWidth, image.naturalHeight]).toEqual([width * 2, height * 2]);
    pixels.clearRect(0, 0, sample.width, sample.height);
    pixels.drawImage(image, 0, 0);
    expect(pixels.getImageData(48, 58, 260, 36).data.some(
      (value, offset, data) => offset % 4 === 0 && value < 128 && Boolean(data[offset + 3]),
    )).toBe(true);
  }
  sample.width = sample.height = 0;

  const early = reader.pageHost(2);
  const word = early?.querySelector('.textLayer span');
  if (!early || !word) throw new Error('Expected selectable text on page 2');
  host.scrollTop = 340;
  expect(reader.getPosition()).toBe(2.25);
  host.scrollTop = 260;
  const { width, height } = word.getBoundingClientRect();
  await userEvent.dragAndDrop(word, word, {
    sourcePosition: { x: 1, y: height / 2 },
    targetPosition: { x: width - 1, y: height / 2 },
  });
  const selection = window.getSelection();
  expect(selection?.toString()).toBe('Fixture page 2');

  expect(made).toHaveLength(40);
  reader.destroy();
  expect(selection?.isCollapsed).toBe(true);
  expect([...revoked].sort()).toEqual([...made].sort());
});

test('opens page 1 while a later page is delayed and another is unreadable', async () => {
  const loading = getDocument({ url: alignmentPdf });
  const pdf = await loading.promise;
  const prototype: unknown = Object.getPrototypeOf(pdf);
  if (!prototype || typeof prototype !== 'object') throw new Error('Expected the PDF.js document prototype');
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'getPage');
  const getPage: unknown = descriptor?.value;
  if (!descriptor || typeof getPage !== 'function') throw new Error('Expected the PDF.js getPage method');
  await loading.destroy();

  const later = Promise.withResolvers<undefined>();
  Object.defineProperty(prototype, 'getPage', { async value(this: PDFDocumentProxy, page: number) {
    if (page === 3) throw new Error('Unreadable fixture page');
    if (page === 2) await later.promise;
    const result: unknown = Reflect.apply(getPage, this, [page]);
    return result;
  } });
  onTestFinished(() => {
    Object.defineProperty(prototype, 'getPage', descriptor);
    later.resolve(undefined);
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await reader.load(numberedPdf);
  expect(reader.pageCount).toBe(40);
  expect(reader.pageHost(1)?.querySelector('img')).toBeTruthy();
  expect(reader.pageHost(2)?.offsetHeight).toBe(260);
  await expect.poll(() => reader.pageHost(4)?.querySelector('img')).toBeTruthy();
  later.resolve(undefined);
  await expect.poll(() => reader.pageHost(2)?.offsetHeight).toBe(320);
});

test('shows decoded pages and frees both draw slots while their text layers are pending', async () => {
  const text = Promise.withResolvers<undefined>();
  onTestFinished(() => { text.resolve(undefined); });
  vi.spyOn(TextLayer.prototype, 'render')
    .mockImplementationOnce(() => text.promise)
    .mockImplementationOnce(() => text.promise);
  const opening = reader.load(numberedPdf);
  await expect.poll(() => host.querySelectorAll('img').length).toBeGreaterThanOrEqual(3);
  await opening;
});

test('recovers selectable text on a redraw after text rendering fails', async () => {
  vi.spyOn(TextLayer.prototype, 'render').mockRejectedValueOnce(new Error('Fixture text failed'));
  await reader.load(alignmentPdf);
  expect(reader.pageHost(1)?.querySelector('img')).toBeTruthy();
  await reader.setZoom(2);
  await expect.poll(() => reader.pageHost(1)?.querySelector('.textLayer span')?.textContent).toBe('alpha');
});

function holdEncodes() {
  const pending = new Map<number, { type: string; finish: (size?: number) => void }>();
  const toBlob: unknown = Reflect.get(HTMLCanvasElement.prototype, 'toBlob');
  if (typeof toBlob !== 'function') throw new Error('Expected canvas image encoding');
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement, callback, type, quality,
  ) {
    const draw = renders.find(({ canvas }) => canvas === this);
    if (!draw) throw new Error('Expected a PDF render before image encoding');
    const hold = (blob: Blob | null) => {
      if (!blob) throw new Error('The fixture canvas could not be encoded');
      pending.set(draw.page, { type: blob.type, finish(size) {
        if (size !== undefined) Object.defineProperty(blob, 'size', { value: size });
        pending.delete(draw.page);
        callback(blob);
      } });
    };
    Reflect.apply(toBlob, this, [hold, type, quality]);
  });
  return { pending, encode };
}

function holdDecode() {
  const decode: unknown = Reflect.get(HTMLImageElement.prototype, 'decode');
  if (typeof decode !== 'function') throw new Error('Expected image decoding');
  const decoded = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const spy = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementationOnce(async function (this: HTMLImageElement) {
    const result: unknown = Reflect.apply(decode, this, []);
    if (!(result instanceof Promise)) throw new Error('Expected an asynchronous image decode');
    await result;
    decoded.resolve(undefined);
    await release.promise;
  });
  return { decoded: decoded.promise, release: () => {
    spy.mockRestore();
    release.resolve(undefined);
  } };
}

test('keeps two slots occupied through encode and decode and switches to JPEG strictly above 160 MiB', async () => {
  const { pending } = holdEncodes();
  const opening = reader.load(numberedPdf);
  await expect.poll(() => pending.size).toBe(2);
  expect(renders.map(({ page }) => page)).toEqual([1, 2]);

  const { decoded, release } = holdDecode();
  pending.get(1)?.finish(160 * 1048576);
  await decoded;
  expect(renders.map(({ page }) => page)).toEqual([1, 2]);
  release();
  await opening;

  await expect.poll(() => pending.get(3)?.type).toBe('image/png');
  const overBudget = holdDecode();
  pending.get(3)?.finish(1);
  await overBudget.decoded;
  pending.get(2)?.finish(0);
  await expect.poll(() => pending.get(4)?.type).toBe('image/jpeg');
  overBudget.release();
  pending.get(4)?.finish();
  await expect.poll(() => host.querySelectorAll('img').length).toBe(4);
  expect(reader.pageHost(1)?.querySelector('img')?.naturalWidth).toBe(480);
  expect(reader.pageHost(4)?.querySelector('img')?.naturalWidth).toBe(336);
});

test.each(['encode', 'decode'] as const)('keeps the drawing available if %s fails', async (stage) => {
  if (stage === 'encode') {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementationOnce((callback) => { callback(null); });
  } else {
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockRejectedValueOnce(new Error('Fixture decode failed'));
  }
  await reader.load(alignmentPdf);
  const canvas = host.querySelector('canvas');
  expect(canvas).toBe(renders[0]?.canvas);
  expect(canvas?.getContext('2d')?.getImageData(72, 120, 100, 120).data.some(
    (value, offset, data) => offset % 4 === 0 && value < 128 && Boolean(data[offset + 3]),
  )).toBe(true);
  expect(revoked).toEqual(made);
  reader.destroy();
  expect(canvas?.width).toBe(0);
  expect(canvas?.height).toBe(0);
});

test.each(['paper switch', 'close', 'private lock'] as const)('releases detached and in-flight drawings on %s', async (action) => {
  const { pending, encode } = holdEncodes();
  const opening = reader.load(numberedPdf);
  await expect.poll(() => pending.size).toBe(2);
  pending.get(1)?.finish();
  await opening;
  const oldFingerprint = reader.fingerprint;
  const oldHost = reader.pageHost(1);
  const image = oldHost?.querySelector('img');
  expect(image).toBeTruthy();
  image?.remove();

  await expect.poll(() => pending.has(3)).toBe(true);
  const { decoded, release } = holdDecode();
  pending.get(3)?.finish();
  await decoded;
  expect(made).toHaveLength(2);
  const oldUrls = [...made].sort();

  let replacement: Promise<void> | undefined;
  if (action === 'paper switch') replacement = reader.load(alignmentPdf);
  else if (action === 'close') reader.destroy();
  else session.abort();
  expect([...revoked].sort()).toEqual(oldUrls);
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector('.textLayer')).toBeNull();
  expect(renders.filter(({ canvas }) => canvas.width || canvas.height)).toHaveLength(0);

  encode.mockRestore();
  pending.get(2)?.finish();
  release();
  await replacement;
  await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve(); }); });
  if (action === 'paper switch') {
    expect(reader.fingerprint).not.toBe(oldFingerprint);
    expect(reader.pageCount).toBe(1);
    expect(reader.pageHost(1)).not.toBe(oldHost);
    await expect.poll(() => host.querySelector('.textLayer')?.textContent).toContain('alpha');
  } else {
    expect(reader.pageCount).toBe(0);
    expect(host.childElementCount).toBe(0);
  }
  expect(made).toHaveLength(action === 'paper switch' ? 3 : 2);
});

test('revokes a superseded zoom image before its delayed decode can publish it', async () => {
  await reader.load(alignmentPdf);
  const { decoded, release } = holdDecode();
  const stale = reader.setZoom(2);
  await decoded;
  const [original, superseded] = made;
  const latest = reader.setZoom(3);
  expect(revoked).toContain(superseded);
  expect(revoked).not.toContain(original);
  release();
  await Promise.all([stale, latest]);
  expect(host.querySelector('img')?.src).toBe(made[2]);
  expect([...revoked].sort()).toEqual([original, superseded].sort());
});
