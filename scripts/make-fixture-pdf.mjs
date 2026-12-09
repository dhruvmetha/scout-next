import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

const pdf = await PDFDocument.create({ updateMetadata: false });
const page = pdf.addPage([400, 500]);
page.drawText('alpha', { x: 36, y: 450, size: 18 });
page.drawText('bravo', { x: 36, y: 420, size: 18 });
page.drawText('charlie', { x: 220, y: 450, size: 18 });

await writeFile(new URL('../tests/spike/fixture.pdf', import.meta.url), await pdf.save());
