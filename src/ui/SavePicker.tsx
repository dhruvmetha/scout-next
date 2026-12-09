import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button } from './Button';
import { Stack } from './Layout';
import { Sheet } from './Sheet';
import { TextField } from './TextField';

type ListState = {
  id: string;
  member: boolean;
  pending?: boolean;
  unavailable?: boolean;
};

type SavePickerProps = {
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  paperId: string;
  readingList: ListState;
  personalLists: readonly (ListState & { label: string })[];
  onToggle: (paperId: string, listId: string) => void;
  onCreate: (paperId: string, name: string) => void | Promise<void>;
};

type Draft = { paperId: string; name: string; status: 'editing' | 'pending' | 'failed' | 'created' };

export function SavePicker({
  trigger, open, onOpenChange, paperId, readingList, personalLists, onToggle, onCreate,
}: SavePickerProps) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const newList = useRef<HTMLButtonElement>(null);
  const activeDraft = open && draft?.paperId === paperId ? draft : null;
  if (draft && !activeDraft) setDraft(null);

  const status = activeDraft?.status;
  const creating = status === 'pending';
  useEffect(() => {
    if (status === 'editing' || status === 'failed') form.current?.querySelector('input')?.focus();
    if (status === 'created') newList.current?.focus();
  }, [status]);

  return (
    <Sheet trigger={trigger} title="Save to" open={open} onOpenChange={onOpenChange}>
      {/* A new paper or list gets a new button so a held press cannot transfer. */}
      <Stack key={paperId} gap="4">
        {[{ ...readingList, label: 'Reading list' }, ...personalLists].map((choice) => (
          <Button
            key={choice.id}
            variant="quiet"
            aria-pressed={choice.member}
            aria-busy={choice.pending || undefined}
            disabled={choice.pending || choice.unavailable}
            onClick={() => { onToggle(paperId, choice.id); }}
          >
            {choice.label}{choice.member && <span aria-hidden="true">&nbsp;✓</span>}
          </Button>
        ))}
        {activeDraft && status !== 'created' ? (
          <form ref={form} onSubmit={(event) => {
            event.preventDefault();
            const name = activeDraft.name.trim();
            if (!name || creating) return;
            const pending: Draft = { paperId, name: activeDraft.name, status: 'pending' };
            setDraft(pending);
            void Promise.resolve().then(() => onCreate(paperId, name)).then(
              () => { setDraft((current) => current === pending ? { ...pending, status: 'created' } : current); },
              () => { setDraft((current) => current === pending ? { ...pending, status: 'failed' } : current); },
            );
          }}>
            <Stack gap="8">
              <TextField
                label="List name"
                value={activeDraft.name}
                disabled={creating}
                onChange={(name) => { setDraft({ paperId, name, status: 'editing' }); }}
              />
              {status === 'failed' && <div role="alert">Could not create the list. Try again.</div>}
              <Button variant="primary" type="submit" disabled={creating || !activeDraft.name.trim()}>
                Add
              </Button>
            </Stack>
          </form>
        ) : (
          <Button
            variant="quiet"
            ref={newList}
            onClick={() => { setDraft({ paperId, name: '', status: 'editing' }); }}
          >
            + New list
          </Button>
        )}
      </Stack>
    </Sheet>
  );
}
