import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n, { LANGUAGE_STORAGE_KEY } from './index';
import { LanguageSwitcher } from '../components/LanguageSwitcher';

describe('i18n & LanguageSwitcher', () => {
  beforeEach(async () => {
    localStorage.clear();
    await i18n.changeLanguage('bn');
  });

  it('defaults to Bengali (bn) and switches cleanly to English (en)', async () => {
    const user = userEvent.setup();
    render(<LanguageSwitcher />);

    expect(i18n.t('app.name')).toBe('বাংলার খবর');
    expect(document.documentElement.lang).toBe('bn');

    await user.click(screen.getByRole('button', { name: 'English' }));

    expect(i18n.t('app.name')).toBe('BanglaNews');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });
});
