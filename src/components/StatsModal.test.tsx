import type { ReactNode } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';
import StatsModal from './StatsModal';
import { createEmptyHistory } from '../services/readingHistory';

vi.mock('recharts', () => ({
    ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div data-testid="chart">{children}</div>,
    PieChart: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Pie: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Cell: () => null,
    Tooltip: () => null
}));

afterEach(() => {
    cleanup();
});

describe('StatsModal', () => {
    it('displays persistent category and source stats independent of the current feed', () => {
        const history = {
            version: 1,
            records: {
                'id-1': { id: 'id-1', readAt: '2026-11-28T00:00:00Z', dateKey: '2026-11-28', category: 'Politics', source: 'প্রথম আলো', sourceId: null },
                'id-2': { id: 'id-2', readAt: '2026-11-29T00:00:00Z', dateKey: '2026-11-29', category: 'Politics', source: 'প্রথম আলো', sourceId: null }
            }
        };

        const { container } = render(
            <StatsModal isOpen={true} onClose={() => {}} readingHistory={history} />
        );

        expect(container.textContent).toContain('2');
        expect(container.textContent).toContain('প্রথম আলো');
        expect(container.textContent).toContain('Politics (2)');
    });

    it('renders a recovery banner and invokes onRecoverHistory when history is corrupted', () => {
        const onRecover = vi.fn();
        const { getByRole, getByText } = render(
            <StatsModal
                isOpen={true}
                onClose={() => {}}
                readingHistory={createEmptyHistory()}
                historyCorrupted={true}
                onRecoverHistory={onRecover}
            />
        );

        expect(getByRole('alert')).toBeTruthy();
        fireEvent.click(getByText('ইতিহাস রিসেট করুন'));
        expect(onRecover).toHaveBeenCalledTimes(1);
    });
});
