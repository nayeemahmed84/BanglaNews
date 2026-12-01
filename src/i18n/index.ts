import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

import bnTranslation from './locales/bn.json';
import enTranslation from './locales/en.json';

export type SupportedLanguage = 'bn' | 'en';
export const LANGUAGE_STORAGE_KEY = 'banglanews-language';

if (!i18n.isInitialized) {
  i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
      lng:
        typeof window !== 'undefined'
          ? (window.localStorage?.getItem(LANGUAGE_STORAGE_KEY) as SupportedLanguage | null) ?? 'bn'
          : 'bn',
      fallbackLng: 'bn',
      supportedLngs: ['bn', 'en'],
      defaultNS: 'common',
      ns: ['common'],
      detection: {
        order: ['localStorage', 'htmlTag', 'navigator'],
        caches: ['localStorage'],
        lookupLocalStorage: LANGUAGE_STORAGE_KEY,
      },
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
      resources: {
        bn: { common: bnTranslation },
        en: { common: enTranslation },
      },
    });
}

export default i18n;
