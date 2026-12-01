import { Globe, Check } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import type { SupportedLanguage } from '../i18n';
import './LanguageSwitcher.css';

const LANGUAGES: Array<{ code: SupportedLanguage; name: string; nativeName: string }> = [
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { code: 'en', name: 'English', nativeName: 'English' },
];

export const LanguageSwitcher = () => {
  const { t, changeLanguage, currentLanguage } = useTranslation('common');

  return (
    <div className="language-switcher" role="group" aria-label={t('settings.appearance.language')}>
      <span className="language-switcher-icon" aria-hidden="true">
        <Globe size={16} />
      </span>
      <div className="language-switcher-options">
        {LANGUAGES.map((lang) => {
          const active = currentLanguage === lang.code;
          return (
            <button
              key={lang.code}
              type="button"
              aria-pressed={active}
              className={`lang-option-btn ${active ? 'active' : ''}`}
              onClick={() => changeLanguage(lang.code)}
            >
              <span>{lang.nativeName}</span>
              {active && <Check size={14} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default LanguageSwitcher;
