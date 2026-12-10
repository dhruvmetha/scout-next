import type { Meta, StoryObj } from '@storybook/react-vite';
import { createRoot } from 'react-dom/client';
import { expect, waitFor, within } from 'storybook/test';
import { AbstractText } from '../../src/ui/AbstractText';

const meta = {
  title: 'AbstractText',
  component: AbstractText,
} satisfies Meta<typeof AbstractText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Plain: Story = {
  args: { text: 'The rover costs $5 and crosses loose gravel.' },
  play: async ({ args, canvasElement }) => {
    await expect(within(canvasElement).getByText(args.text)).toBeVisible();

    const probe = canvasElement.ownerDocument.createElement('div');
    const root = createRoot(probe);
    const mathStart = performance.now();
    try {
      root.render(<AbstractText text="$x$" />);
      await waitFor(() => expect(probe.querySelector('math')).not.toBeNull());
      const requests = performance.getEntriesByType('resource').filter(({ name }) => /katex/i.test(name));
      await expect(requests.length).toBeGreaterThan(0);
      await expect(requests.filter(({ startTime }) => startTime < mathStart)).toEqual([]);
    } finally {
      root.unmount();
    }
  },
};

export const Math: Story = {
  args: { text: String.raw`Wheel slip is $s=1-v/r\omega$ and \(s<1\). \emph{Then} $$v=0$$ gives \[s=1\].` },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('.katex')).toHaveLength(4));
    await expect(canvasElement.querySelectorAll('.katex-display')).toHaveLength(2);
    await expect(canvasElement).toHaveTextContent('Wheel slip is');
    await expect(within(canvasElement).getByText('Then').tagName).toBe('EM');
  },
};

export const Malformed: Story = {
  args: { text: String.raw`At $s=1$, the formula $\frac{1}{$ is incomplete.` },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('.katex')).toHaveLength(1));
    await expect(within(canvasElement).getByText(String.raw`$\frac{1}{$`)).toBeVisible();
  },
};

export const LiteralMarkup: Story = {
  args: { text: String.raw`The label reads <b>rover</b>. $\href{https://example.invalid/}{label}$ is next to $x$.` },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('math')).not.toHaveLength(0));
    await expect(canvasElement).toHaveTextContent('<b>rover</b>');
    await expect(canvasElement.querySelector('b, a')).toBeNull();
  },
};

export const TexProse: Story = {
  args: { text: String.raw`\textbf{<img onerror>} \textit{tilt} \emph{slip} \texttt{a\_b} \%\&\#\_\$` },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect((await canvas.findByText('<img onerror>')).tagName).toBe('STRONG');
    await expect(canvas.getByText('tilt').tagName).toBe('EM');
    await expect(canvas.getByText('slip').tagName).toBe('EM');
    await expect(canvas.getByText('a_b').tagName).toBe('CODE');
    await expect(canvas.getByText('%&#_$')).toBeVisible();
    await expect(canvasElement.querySelector('img')).toBeNull();
  },
};
