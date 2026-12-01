export type AppLocale = 'bn-BD' | 'en-US';

export const getLocaleForLanguage = (lang: string | undefined): AppLocale =>
  lang && lang.toLowerCase().startsWith('en') ? 'en-US' : 'bn-BD';

export const formatNumber = (num: number, locale: AppLocale = 'bn-BD'): string => {
  if (!Number.isFinite(num)) return '';
  return new Intl.NumberFormat(locale).format(num);
};

export const formatDate = (
  date: Date | string | number | null | undefined,
  locale: AppLocale = 'bn-BD',
  options?: Intl.DateTimeFormatOptions
): string => {
  if (date === null || date === undefined) return '';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale, options).format(d);
};

export const formatRelativeTime = (
  date: Date | string | number,
  locale: AppLocale = 'bn-BD',
  now: Date = new Date()
): string => {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';

  const diffMs = Math.max(0, now.getTime() - d.getTime());
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return locale === 'bn-BD' ? 'এইমাত্র' : 'Just now';
  if (diffMins < 60) {
    return locale === 'bn-BD'
      ? `${formatNumber(diffMins, locale)} মিনিট আগে`
      : `${diffMins} min ago`;
  }
  if (diffHours < 24) {
    return locale === 'bn-BD'
      ? `${formatNumber(diffHours, locale)} ঘন্টা আগে`
      : `${diffHours}h ago`;
  }
  if (diffDays < 7) {
    return locale === 'bn-BD'
      ? `${formatNumber(diffDays, locale)} দিন আগে`
      : `${diffDays}d ago`;
  }
  return formatDate(d, locale, { day: 'numeric', month: 'short', year: 'numeric' });
};
