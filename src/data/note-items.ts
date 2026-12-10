import { highlightColors } from '../platform/storage';
import { hasHand, type PaperNotes } from './formats/notes';

type NoteFilters = { colors: ReadonlySet<string>; comments: boolean; notes: boolean; q: string };

const passageText = (annotation: PaperNotes['annos'][number]) => `${annotation.quote} ${annotation.note ?? ''}`;

export function noteItems(paperNotes: PaperNotes, sort: 'page' | 'recent', filters: NoteFilters, editingId: string | null) {
  const items = [
    ...paperNotes.entries.map(entry => ({
      id: entry.id, type: 'note', created: entry.created ?? '', page: 0, y: 0, x: 0, color: null, text: entry.text,
    })),
    ...paperNotes.annos.filter(annotation => annotation.kind !== 'ref' && (
      annotation.kind !== 'note' || annotation.note?.trim() || hasHand(annotation)
    )).map(annotation => ({
      id: annotation.id, type: annotation.kind === 'hl' ? 'hl' : 'comment', created: annotation.created ?? '',
      page: annotation.page, y: annotation.rects[0]?.[1] ?? 0, x: annotation.rects[0]?.[0] ?? 0,
      color: annotation.color === 'yellow' ? 'orange' : annotation.color ?? null, text: passageText(annotation),
    })),
  ];
  const hasTypeFilter = filters.colors.size > 0 || filters.comments || filters.notes;
  const query = filters.q.toLowerCase();
  const visible = items.filter(item => {
    if (editingId === item.id || editingId === `a:${item.id}`) return true;
    const matchesType = item.type === 'hl' ? item.color !== null && filters.colors.has(item.color)
      : item.type === 'comment' ? filters.comments : filters.notes;
    return (!hasTypeFilter || matchesType) && (!query || item.text.toLowerCase().includes(query));
  });
  visible.sort(sort === 'recent' ? (a, b) => b.created.localeCompare(a.created)
    : (a, b) => a.page - b.page || a.y - b.y || a.x - b.x || a.created.localeCompare(b.created));
  return {
    ids: visible.map(item => item.id),
    showOrder: items.length >= 3,
    showFilters: items.length >= 6 || hasTypeFilter || query !== '',
    choices: {
      colors: highlightColors.filter(color => filters.colors.has(color)
        || items.some(item => item.type === 'hl' && item.color === color)),
      comments: filters.comments || items.some(item => item.type === 'comment'),
      notes: filters.notes || items.some(item => item.type === 'note'),
    },
  };
}

export function citationChoices(paperNotes: PaperNotes, query: string) {
  if (!/^[^\]\n]{0,40}$/.test(query)) return [];
  const match = query.toLowerCase();
  return paperNotes.annos.filter(annotation => annotation.kind !== 'ref'
    && (!match || passageText(annotation).toLowerCase().includes(match)))
    .sort((a, b) => a.page - b.page)
    .slice(0, 12)
    .map(({ id, page, quote, kind, color }) => ({
      id, page, quote, kind,
      color: kind === 'hl' ? highlightColors.find(name => name === color) ?? 'orange' : 'note-line',
    }));
}
