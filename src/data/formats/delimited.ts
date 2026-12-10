export function readDelimited(bytes: Uint8Array, file: string, limit: number, delimiter: ',' | '|' = ',') {
  if (bytes.length > limit) throw new Error(file + ' exceeds its size limit.');

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(file + ' contains invalid UTF-8.');
  }
  if (text.includes('\0')) throw new Error(file + ' contains NUL.');

  const records: string[][] = [];
  const boundary = delimiter === '|' ? /["|\r\n]/g : /[",\r\n]/g;
  for (let index = 0; index < text.length;) {
    if (text[index] === '\r' && text[index + 1] === '\n') index++;
    if (text[index] === '\n') {
      index++;
      continue;
    }
    const cells: string[] = [];
    for (;;) {
      if (text[index] === '"') {
        let cell = '';
        index++;
        for (;;) {
          const quote = text.indexOf('"', index);
          if (quote < 0) throw new Error(file + ' contains an unclosed quote.');
          cell += text.slice(index, quote);
          index = quote + 1;
          if (text[index] !== '"') break;
          cell += '"';
          index++;
        }
        cells.push(cell);
      } else {
        const start = index;
        boundary.lastIndex = start;
        index = boundary.exec(text)?.index ?? text.length;
        cells.push(text.slice(start, index));
      }
      if (text[index] !== delimiter) break;
      index++;
    }
    records.push(cells);
    if (index === text.length) break;
    if (text[index] === '\r' && text[index + 1] === '\n') index++;
    if (text[index] !== '\n') throw new Error(file + ' contains invalid CSV quoting or a bare carriage return.');
    index++;
  }

  const [header, ...body] = records;
  if (!header || header.includes('') || new Set(header).size !== header.length) {
    throw new Error(file + ' has an invalid header.');
  }
  const rows = body.map((cells) => {
    if (cells.length !== header.length) throw new Error(file + ' contains a row with the wrong width.');
    return Object.fromEntries(header.map((name, index) => [name, cells[index] ?? '']));
  });
  return { header, rows };
}
