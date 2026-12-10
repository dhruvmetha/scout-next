import type { Paper } from './catalog';
import venues from './formats/venues.json';

const venueRules = venues.map(([name, full, kind, pattern, flags]) => {
  if (!name || !kind || pattern === undefined) throw new Error('Incomplete venue rule');
  return { name, full: full ?? '', kind, match: new RegExp(pattern, flags) };
});
const preprints = ['arXiv', 'engrXiv', 'HAL', 'OpenReview'];

export function venueOf(paper: Paper) {
  const raw = paper.venue?.trim() ?? '';
  const edition = raw.match(/\b20\d{2}\b/)?.[0] ?? paper.publishing_date?.match(/\b20\d{2}\b/)?.[0];
  const year = edition ? Number(edition) : null;
  const venue = (name: string, full: string, kind: string) => ({ name, full, kind, year,
    ...(kind === 'journal' && /^(RA-L|T-RO|IJRR) 20\d{2}$/.test(raw) && { issueEdition: true }),
  });
  if (!raw || raw === 'not specified') return venue('Unknown venue', '', 'other');
  if (/ph\.?\s?d|thesis|dissertation/i.test(raw)) return venue('Theses', 'PhD theses and dissertations', 'other');
  if (/workshop/i.test(raw) && !/Algorithmic Foundations/i.test(raw)) {
    const conference = venueRules.find(rule => rule.kind === 'conference' && rule.match.test(raw));
    return conference ? venue(`${conference.name} Workshops`, `Workshops at ${conference.name}`, 'workshop')
      : venue('Other workshops', 'Standalone and unlisted workshops', 'workshop');
  }
  const lower = raw.toLowerCase();
  const preprint = preprints.find(name => lower.includes(name.toLowerCase()));
  if (/submitted|submission/i.test(raw)) return venue(preprint ?? 'arXiv', 'Preprint, under submission', 'preprint');
  const known = venueRules.find(rule => rule.match.test(raw));
  if (known) return venue(known.name, known.full, known.kind);
  if (preprint || /^preprint$/i.test(raw)) return venue(preprint ?? 'Other preprints', '', 'preprint');
  if (/^IEEE Transactions \(/i.test(raw)) return venue('IEEE Transactions', 'Journal not identified', 'journal');
  const clean = raw.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\b20\d{2}\b/g, '').replace(/\s+/g, ' ').trim();
  const journal = /journal|transactions|letters|trans\.|proceedings|reports|science|sensors|entropy|biomimetic|neurocomputing|applications|practice|systems|control|intelligen|access|results|monitoring/i;
  return venue(clean || raw, '', journal.test(clean) ? 'journal' : 'other');
}

export function paperVenueName(paper: Paper) {
  const findings = paper.venue?.trim().match(/^(Findings of .+?)(?:\s+20\d{2})?$/i)?.[1];
  if (findings) return findings.trim();
  const { name, kind } = venueOf(paper);
  return name === 'Unknown venue' || kind === 'preprint' ? '' : name;
}

export function rowVenueLabel(paper: Paper) {
  const { name, kind, year, issueEdition } = venueOf(paper);
  if (name === 'Unknown venue') return '';
  if (kind === 'workshop' || name === 'Other preprints') {
    return paper.venue?.replace(/\s*\((OpenReview|arXiv)\)\s*/ig, ' ').replace(/\s+/g, ' ').trim() || name;
  }
  if (name === 'Theses') return 'PhD thesis';
  return year && (kind === 'conference' || issueEdition) ? `${name} ${String(year)}` : name;
}
