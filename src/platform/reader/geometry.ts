export type PageRect = { x: number; y: number; w: number; h: number };
export type InkPoint = { x: number; y: number; p: number };

export function toPageRect(client: DOMRectReadOnly, page: DOMRectReadOnly): PageRect {
  return {
    x: (client.x - page.x) / page.width,
    y: (client.y - page.y) / page.height,
    w: client.width / page.width,
    h: client.height / page.height,
  };
}

export function toClientRect(rect: PageRect, page: DOMRectReadOnly): DOMRect {
  return new DOMRect(
    page.x + rect.x * page.width,
    page.y + rect.y * page.height,
    rect.w * page.width,
    rect.h * page.height,
  );
}
