export const RawHtml = (s: string) => <main dangerouslySetInnerHTML={{ __html: s }} />;

export function setMarkup(el: Element, s: string) {
  el.innerHTML = s;
  el['outerHTML'] = s;
}
