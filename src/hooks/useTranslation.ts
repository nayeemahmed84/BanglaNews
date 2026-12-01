import { useTranslation as useI18nTranslation } from 'react-i18next';
import { useEffect, useCallback } from 'react';
import { LANGUAGE_STORAGE_KEY, type SupportedLanguage } from '../i18n';

export const useTranslation = (namespace = 'common') => {
  const { t, i18n } = useI18nTranslation(namespace);

  const rawLang = (i18n.resolvedLanguage || i18n.language || 'bn').slice(0, 2);
  const currentLanguage: SupportedLanguage = rawLang === 'en' ? 'en' : 'bn';

  const changeLanguage = useCallback(
    (lng: SupportedLanguage) => {
      void i18n.changeLanguage(lng);
      try {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, lng);
      } catch {
        // Ignore storage errors in private browsing
      }
    },
    [i18n]
  );

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = currentLanguage;
      document.documentElement.dir = 'ltr';
    }
  }, [currentLanguage]);

  return { t, changeLanguage, currentLanguage, i18n };
};
