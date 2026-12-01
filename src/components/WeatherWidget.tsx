import { useState, useEffect, useRef, useCallback } from 'react';
import { Cloud, Sun, CloudRain, CloudSnow, CloudLightning, MapPin, MapPinOff, type LucideIcon } from 'lucide-react';
import {
    getPreference,
    setPreference,
    PREFERENCE_KEYS,
} from '../services/database/repositories/preferencesRepository';
import './WeatherWidget.css';

interface Coords {
    lat: number;
    lon: number;
}

interface CurrentWeather {
    temperature: number;
    weathercode: number;
}

const DHAKA_COORDS: Readonly<Coords> = Object.freeze({ lat: 23.8103, lon: 90.4125 });

const WEATHER_CODES: Record<number, { icon: LucideIcon; label: string }> = {
    0: { icon: Sun, label: 'পরিষ্কার' },
    1: { icon: Sun, label: 'আংশিক মেঘলা' },
    2: { icon: Cloud, label: 'মেঘলা' },
    3: { icon: Cloud, label: 'আকাশ ঢাকা' },
    45: { icon: Cloud, label: 'কুয়াশা' },
    48: { icon: Cloud, label: 'কুয়াশা' },
    51: { icon: CloudRain, label: 'হালকা বৃষ্টি' },
    53: { icon: CloudRain, label: 'বৃষ্টি' },
    55: { icon: CloudRain, label: 'ভারী বৃষ্টি' },
    61: { icon: CloudRain, label: 'বৃষ্টি' },
    63: { icon: CloudRain, label: 'বৃষ্টি' },
    65: { icon: CloudRain, label: 'ভারী বৃষ্টি' },
    71: { icon: CloudSnow, label: 'তুষারপাত' },
    73: { icon: CloudSnow, label: 'তুষারপাত' },
    75: { icon: CloudSnow, label: 'ভারী তুষারপাত' },
    95: { icon: CloudLightning, label: 'বজ্রপাত' },
    96: { icon: CloudLightning, label: 'বজ্রসহ বৃষ্টি' },
    99: { icon: CloudLightning, label: 'ভারী বজ্রবৃষ্টি' },
};

const WeatherWidget = () => {
    const [useMyLocation, setUseMyLocation] = useState(false);
    const [coords, setCoords] = useState<Coords>(DHAKA_COORDS);
    const [locationName, setLocationName] = useState('ঢাকা');
    const [weather, setWeather] = useState<CurrentWeather | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [locationNotice, setLocationNotice] = useState<string | null>(null);

    const activeFetchControllerRef = useRef<AbortController | null>(null);
    const requestSeqRef = useRef(0);
    const mountedRef = useRef(true);

    const persistConsent = useCallback(async (granted: boolean) => {
        try {
            await setPreference(
                PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT,
                granted ? 'granted' : 'default'
            );
            return true;
        } catch (err) {
            console.error('Failed to persist weather location consent:', err);
            if (mountedRef.current) {
                setLocationNotice('অবস্থানের পছন্দ সংরক্ষণ করা যায়নি।');
            }
            return false;
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            activeFetchControllerRef.current?.abort();
        };
    }, []);

    const fetchWeatherForCoords = useCallback(async (lat: number, lon: number) => {
        if (activeFetchControllerRef.current) {
            activeFetchControllerRef.current.abort();
        }
        const controller = new AbortController();
        activeFetchControllerRef.current = controller;
        const seq = ++requestSeqRef.current;

        try {
            const response = await fetch(
                `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true`,
                { signal: controller.signal }
            );

            if (!response.ok) {
                throw new Error('আবহাওয়ার তথ্য লোড করা যায়নি');
            }

            const data = await response.json();
            if (!mountedRef.current || controller.signal.aborted || requestSeqRef.current !== seq) {
                return;
            }

            setWeather(data.current_weather || null);
            setError(null);
            setLoading(false);
        } catch (err) {
            const errorObj = err as { name?: string; message?: string } | null;
            if (errorObj?.name === 'AbortError' || !mountedRef.current || requestSeqRef.current !== seq) {
                return;
            }
            setError(errorObj?.message || 'আবহাওয়া লোড হয়নি');
            setLoading(false);
        }
    }, []);

    const requestUserLocation = useCallback(() => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
            setUseMyLocation(false);
            void persistConsent(false);
            setCoords(DHAKA_COORDS);
            setLocationName('ঢাকা');
            setLocationNotice('এই ব্রাউজারে লোকেশন সুবিধা নেই — ঢাকার আবহাওয়া দেখানো হচ্ছে।');
            return;
        }

        setLocationNotice(null);
        navigator.geolocation.getCurrentPosition(
            async (position) => {
                if (!mountedRef.current) return;
                const saved = await persistConsent(true);
                if (!mountedRef.current) return;
                if (!saved) {
                    return;
                }
                const nextCoords = {
                    lat: position.coords.latitude,
                    lon: position.coords.longitude
                };
                setUseMyLocation(true);
                setCoords(nextCoords);
                setLocationName('আমার অবস্থান');
                setLocationNotice(null);
            },
            async () => {
                if (!mountedRef.current) return;
                setUseMyLocation(false);
                await persistConsent(false);
                if (!mountedRef.current) return;
                setCoords(DHAKA_COORDS);
                setLocationName('ঢাকা');
                setLocationNotice('অবস্থানের অনুমতি পাওয়া যায়নি — ঢাকার আবহাওয়া দেখানো হচ্ছে।');
            },
            { timeout: 10000 }
        );
    }, [persistConsent]);

    // Hydrate stored consent asynchronously from SQLite; if opted in, resolve location once
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const consent = (await getPreference(PREFERENCE_KEYS.WEATHER_LOCATION_CONSENT)) ?? 'default';
                if (cancelled || !mountedRef.current) return;
                if (consent === 'granted') {
                    setUseMyLocation(true);
                    requestUserLocation();
                }
            } catch (err) {
                console.error('Failed to read weather location consent:', err);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [requestUserLocation]);

    // Fetch weather for the currently chosen coordinates and refresh every 30 minutes (never re-requesting geolocation)
    useEffect(() => {
        fetchWeatherForCoords(coords.lat, coords.lon);

        const interval = setInterval(() => {
            fetchWeatherForCoords(coords.lat, coords.lon);
        }, 30 * 60 * 1000);

        return () => {
            clearInterval(interval);
            activeFetchControllerRef.current?.abort();
        };
    }, [coords.lat, coords.lon, fetchWeatherForCoords]);

    const handleToggleLocation = async () => {
        if (useMyLocation) {
            const saved = await persistConsent(false);
            if (!saved || !mountedRef.current) return;
            setUseMyLocation(false);
            setCoords(DHAKA_COORDS);
            setLocationName('ঢাকা');
            setLocationNotice(null);
        } else {
            requestUserLocation();
        }
    };

    const WeatherIcon = weather ? (WEATHER_CODES[weather.weathercode]?.icon || Sun) : Cloud;
    const weatherLabel = weather ? (WEATHER_CODES[weather.weathercode]?.label || 'স্বাভাবিক') : '';

    return (
        <div
            className="weather-widget fade-in"
            title={
                locationNotice ||
                (error
                    ? `আবহাওয়া ত্রুটি: ${error}`
                    : `${locationName}${weatherLabel ? `: ${weatherLabel}` : ''}`)
            }
        >
            {error ? (
                <span className="weather-error" role="status">আবহাওয়া অনুপলব্ধ</span>
            ) : loading || !weather ? (
                <span className="weather-loading">...</span>
            ) : (
                <>
                    <WeatherIcon size={18} className="weather-icon" />
                    <span className="weather-temp">{Math.round(weather.temperature)}°C</span>
                    <span className="weather-location">{locationName}</span>
                </>
            )}

            <button
                type="button"
                className="weather-location-toggle"
                onClick={handleToggleLocation}
                aria-label={
                    useMyLocation
                        ? 'ঢাকার পূর্বাভাসে ফিরে যান'
                        : 'স্থানীয় আবহাওয়ার জন্য আমার অবস্থান ব্যবহার করুন'
                }
                aria-pressed={useMyLocation}
                title={
                    useMyLocation
                        ? 'স্থানীয় আবহাওয়া বন্ধ করে ঢাকায় ফিরে যান'
                        : 'আপনার এলাকার আবহাওয়া দেখাতে অবস্থান অনুমতি দিন'
                }
                style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'inherit',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: '2px'
                }}
            >
                {useMyLocation ? <MapPinOff size={14} /> : <MapPin size={14} />}
            </button>
        </div>
    );
};

export default WeatherWidget;
