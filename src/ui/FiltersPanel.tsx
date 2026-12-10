import { useId, useState } from 'react';
import { Button } from './Button';
import { Cluster, Stack } from './Layout';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import styles from './FiltersPanel.module.css';

type Choice = { id: string; label: string; checked: boolean };
type CountedChoice = Choice & { count: number };
type FilterYear = { mode: 'any' } | { mode: 'since'; since: number } | { mode: 'range'; from: number; to: number };
const showChoices = [['all', 'All'], ['unread', 'Unread'], ['read', 'Read']] as const;
type FilterShow = (typeof showChoices)[number][0];

export type FiltersDraft = {
  interestIds: readonly string[];
  venueIds: readonly string[];
  year: FilterYear;
  show?: FilterShow;
  listIds?: readonly string[];
};

type FiltersPanelProps = {
  open: boolean;
  appliedCount?: number;
  interests: readonly (CountedChoice & { group: 'Core' | 'Related' })[];
  venues: readonly CountedChoice[];
  years: readonly number[];
  sinceYears: readonly number[];
  year: FilterYear;
  show?: FilterShow;
  lists?: readonly Choice[];
  matchingCount: number;
  onOpen: () => void;
  onDraftChange: (next: FiltersDraft) => void;
  onClear: () => void;
  onApply: () => void;
  onDismiss: () => void;
};

export function FiltersPanel({
  open, appliedCount = 0, interests, venues, years, sinceYears, year, show, lists, matchingCount,
  onOpen, onDraftChange, onClear, onApply, onDismiss,
}: FiltersPanelProps) {
  const showName = useId();
  const [venueSearch, setVenueSearch] = useState('');
  const [allVenues, setAllVenues] = useState(false);
  const query = venueSearch.trim().toLowerCase();
  const matchingVenues = venues.filter(({ label }) => label.toLowerCase().includes(query));
  const showMore = !query && !allVenues && matchingVenues.length > 6;
  const rangeYears = year.mode === 'range' ? [...new Set([...years, year.from, year.to])].sort((a, b) => b - a) : [];
  const draft: FiltersDraft = {
    interestIds: interests.filter(({ checked }) => checked).map(({ id }) => id),
    venueIds: venues.filter(({ checked }) => checked).map(({ id }) => id),
    year,
    ...(show && { show }),
    ...(lists && { listIds: lists.filter(({ checked }) => checked).map(({ id }) => id) }),
  };

  function renderChoices(choices: readonly (Choice | CountedChoice)[], field: 'interestIds' | 'venueIds' | 'listIds') {
    const selected = draft[field] ?? [];
    return choices.map((choice) => {
      const { id, label, checked } = choice;
      const count = 'count' in choice ? choice.count : undefined;
      return (
        <label key={id} className={styles.choice} data-zero={count === 0}>
          <input type="checkbox" checked={checked} onChange={(event) => {
            const ids = event.currentTarget.checked ? [...selected, id] : selected.filter((value) => value !== id);
            onDraftChange({ ...draft, [field]: ids });
          }} />
          <span>{label}</span>
          {count !== undefined && <span className={styles.count}>{count}</span>}
        </label>
      );
    });
  }

  return (
    <Sheet
      title="Filters"
      fullHeight
      trigger={
        <Button variant="secondary" aria-label="Filters"
          aria-description={appliedCount > 0 ? `${String(appliedCount)} applied` : undefined}>
          Filters
          {appliedCount > 0 && <span className={styles.badge}>{appliedCount}</span>}
        </Button>
      }
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setVenueSearch('');
          setAllVenues(false);
          onOpen();
        } else {
          onDismiss();
        }
      }}
    >
      <Stack gap="16">
        <div className={styles.close}><Button variant="quiet" onClick={onDismiss}>Close filters</Button></div>
        {show && (
          <fieldset className={styles.group}>
            <legend>Show</legend>
            {showChoices.map(([value, label]) => (
              <label key={value} className={styles.choice}>
                <input type="radio" name={showName} checked={show === value}
                  onChange={() => { onDraftChange({ ...draft, show: value }); }} />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className={styles.group}>
          <legend>Interest</legend>
          {(['Core', 'Related'] as const).map((group) => {
            const choices = interests.filter((choice) => choice.group === group);
            return choices.length > 0 && (
              <div key={group}>
                <h3 className={styles.subheading}>{group}</h3>
                {renderChoices(choices, 'interestIds')}
              </div>
            );
          })}
        </fieldset>
        <fieldset className={styles.group}>
          <legend>Venue</legend>
          <TextField label="Search venues" type="search" value={venueSearch} onChange={setVenueSearch} />
          {renderChoices(showMore ? matchingVenues.slice(0, 6) : matchingVenues, 'venueIds')}
          {!matchingVenues.length && <p className={styles.empty}>No venue matches.</p>}
          {showMore && (
            <Button variant="quiet" onClick={(event) => {
              event.currentTarget.closest('fieldset')?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
              setAllVenues(true);
            }}>Show all {matchingVenues.length} venues</Button>
          )}
        </fieldset>
        <fieldset className={styles.group}>
          <legend>Year</legend>
          <Cluster gap="8">
            <Button variant="secondary" aria-pressed={year.mode === 'any'}
              onClick={() => { onDraftChange({ ...draft, year: { mode: 'any' } }); }}>Any time</Button>
            {sinceYears.map((since) => (
              <Button key={since} variant="secondary" aria-pressed={year.mode === 'since' && year.since === since}
                onClick={() => { onDraftChange({ ...draft, year: { mode: 'since', since } }); }}>Since {since}</Button>
            ))}
            <Button variant="secondary" aria-pressed={year.mode === 'range'} disabled={!years.length}
              onClick={() => {
                onDraftChange({ ...draft, year: { mode: 'range', from: Math.min(...years), to: Math.max(...years) } });
              }}>Custom range</Button>
          </Cluster>
          {year.mode === 'range' && (
            <div className={styles.range}>
              {(['from', 'to'] as const).map((bound) => (
                <label key={bound}>
                  {bound === 'from' ? 'From' : 'To'}
                  <select value={year[bound]} onChange={(event) => {
                    onDraftChange({ ...draft, year: { ...year, [bound]: Number(event.currentTarget.value) } });
                  }}>
                    {rangeYears.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
        </fieldset>
        {lists && (
          <fieldset className={styles.group}>
            <legend>Lists</legend>
            {renderChoices(lists, 'listIds')}
          </fieldset>
        )}
        <div className={styles.actions}>
          <Button variant="quiet" onClick={onClear}>Clear all</Button>
          <Button variant="primary" onClick={onApply} disabled={matchingCount === 0}>
            {matchingCount === 0 ? 'No papers match' : `Show ${String(matchingCount)} ${matchingCount === 1 ? 'paper' : 'papers'}`}
          </Button>
        </div>
      </Stack>
    </Sheet>
  );
}
