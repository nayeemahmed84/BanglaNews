import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import WeatherWidget from './WeatherWidget';
import { setupTestDatabase, teardownTestDatabase } from '../services/database/testHelpers.js';
import {
    getPreference,
    getAllPreferences,
    PREFERENCE_KEYS,
} from '../services/database/repositories/preferencesRepository.js';

describe('WeatherWidget consent-based geolocation (SQLite-backed)', () => {
    let getCurrentPositionMock: ReturnType<typeof vi.fn>;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        localStorage.clear();
        await setupTestDatabase();
        getCurrentPositionMock = vi.fn();
        Object.defineProperty(navigator, 'geolocation', {
            value: { getCurrentPosition: getCurrentPositionMock },
            configurable: true,
            writable: true
        });
        fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({ current_weather: { temperature: 29, weathercode: 0 } })
        });
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(async () => {
        cleanup();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        await teardownTestDatabase();
    });

    it('defaults to Dhaka forecast on mount without requesting geolocation', async () => {
        const { findByText } = render(<WeatherWidget />);

        expect(await findByText('ঢাকা')).toBeTruthy();
        expect(await findByText('29°C')).toBeTruthy();
        expect(getCurrentPositionMock).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain('latitude=23.8103');
    });

    it('requests geolocation only after user opts in, persists consent in SQLite without coordinates, and allows opt-out', async () => {
        getCurrentPositionMock.mockImplementation((success: (pos: { coords: { latitude: number; longitude: number } }) => void) => {
            success({ coords: { latitude: 22.3569, longitude: 91.7832 } });
        });

        const { findByText, getByRole } = render(<WeatherWidget />);
        await findByText('ঢাকা');

        const toggleBtn = getByRole('button', { name: /আমার অবস্থান ব্যবহার করুন/ });
        fireEvent.click(toggleBtn);

        expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);
        expect(await findByText('আমার অবস্থান')).toBeTruthy();

        const storedConsent = await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT);
        expect(storedConsent).toBe('granted');
        // Coordinates must not be stored in SQLite preferences
        const allPrefs = await getAllPreferences();
        expect(JSON.stringify(allPrefs)).not.toContain('22.3569');

        // Opt out back to Dhaka
        const optOutBtn = getByRole('button', { name: /ঢাকার পূর্বাভাসে ফিরে যান/ });
        fireEvent.click(optOutBtn);

        expect(await findByText('ঢাকা')).toBeTruthy();
        expect(await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)).toBe('default');
        expect(getCurrentPositionMock).toHaveBeenCalledTimes(1);
    });

    it('handles permission denial gracefully with explicit fallback notice and remains on Dhaka', async () => {
        getCurrentPositionMock.mockImplementation((_success: unknown, error: (err: Error) => void) => {
            error(new Error('Permission denied'));
        });

        const { findByText, getByRole, container } = render(<WeatherWidget />);
        await findByText('ঢাকা');

        fireEvent.click(getByRole('button', { name: /আমার অবস্থান ব্যবহার করুন/ }));

        await waitFor(async () => {
            expect(await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)).toBe('default');
        });
        expect(container.querySelector('.weather-widget')?.getAttribute('title')).toContain('অবস্থানের অনুমতি পাওয়া যায়নি');
        expect(await findByText('ঢাকা')).toBeTruthy();
    });

    it('shows a clear fallback state on network failure and aborts in-flight requests on unmount', async () => {
        fetchMock.mockRejectedValueOnce(new Error('Network down'));

        const { findByRole, unmount } = render(<WeatherWidget />);
        const status = await findByRole('status');
        expect(status.textContent).toContain('আবহাওয়া অনুপলব্ধ');

        // Verify abort signal is passed to fetch and aborted on unmount
        const passedSignal = fetchMock.mock.calls[0][1]?.signal;
        expect(passedSignal).toBeDefined();
        unmount();
        expect(passedSignal.aborted).toBe(true);
    });
});
