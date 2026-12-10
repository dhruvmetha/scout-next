import { useEffect, useRef } from 'react';

const delimiters = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(^|[^\\$])\$([^\s$](?:[^$\n]*?[^\s$\\])?)\$/g;
const proseCommands = /\\(textbf|textit|emph|texttt)\{([^{}]*)\}/g;
const proseEscapes = /\\([%&#_$])/g;
const proseTags = new Map([
  ['textbf', 'strong'],
  ['textit', 'em'],
  ['emph', 'em'],
  ['texttt', 'code'],
]);

function appendProse(content: DocumentFragment, text: string) {
  let end = 0;
  for (const match of text.matchAll(proseCommands)) {
    const [source, command, body] = match;
    const tag = command && proseTags.get(command);
    if (!tag || body === undefined) continue;

    content.append(text.slice(end, match.index).replace(proseEscapes, '$1'));
    const element = content.ownerDocument.createElement(tag);
    element.textContent = body.replace(proseEscapes, '$1');
    content.append(element);
    end = match.index + source.length;
  }
  content.append(text.slice(end).replace(proseEscapes, '$1'));
}

export function AbstractText({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const target = paragraph.current;
    if (!target || !/[$\\]/.test(text)) return;

    const document = target.ownerDocument;
    const content = document.createDocumentFragment();
    const matches = [...text.matchAll(delimiters)];
    if (matches.length === 0) {
      appendProse(content, text);
      target.replaceChildren(content);
      return;
    }

    let active = true;
    void Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([katex]) => {
      if (!active) return;
      let end = 0;
      for (const match of matches) {
        const [source, dollarBlock, bracketBlock, parenInline, prefix = '', dollarInline] = match;
        const formula = dollarBlock ?? bracketBlock ?? parenInline ?? dollarInline;
        if (formula === undefined) continue;

        const start = match.index + prefix.length;
        appendProse(content, text.slice(end, start));
        end = match.index + source.length;
        const span = document.createElement('span');
        try {
          katex.render(formula, span, {
            displayMode: dollarBlock !== undefined || bracketBlock !== undefined,
            throwOnError: true,
            errorColor: 'currentColor',
            trust: false,
            strict: 'ignore',
            maxExpand: 500,
          });
        } catch {
          span.textContent = text.slice(start, end);
        }
        content.append(span);
      }
      appendProse(content, text.slice(end));
      target.replaceChildren(content);
    }).catch(() => undefined);

    return () => { active = false; };
  }, [text]);

  // A new abstract needs a fresh paragraph because the effect replaces its children.
  return <p key={text} ref={paragraph}>{text}</p>;
}
