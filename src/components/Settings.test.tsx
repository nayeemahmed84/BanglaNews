import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Settings from './Settings';
import * as newsService from '../services/newsService';
import * as exportLogsModule from '../utils/exportLogs';
import packageJson from '../../package.json';
import type { AppSettings, NewsSource } from '../types';

vi.mock('../services/newsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/newsService')>();
  return {
    ...actual,
    discoverSource: vi.fn(),
    testSource: vi.fn(),
  };
});

vi.mock('../services/database/repositories/preferencesRepository', () => ({
  getPreference: vi.fn().mockResolvedValue(null),
  setPreference: vi.fn().mockResolvedValue(undefined),
  PREFERENCE_KEYS: {
    DELETED_DEFAULT_SOURCES: 'deleted_default_sources',
    SETTINGS_ACTIVE_TAB: 'settings_active_tab',
  },
}));

vi.mock('../services/database/repositories/articlesRepository', () => ({
  clearNewsCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/imageScraper', () => ({
  clearImageCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../utils/textAnalysis', () => ({
  clearSummaryCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/readingHistory', () => ({
  clearReadingHistoryAsync: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../utils/exportLogs', () => ({
  exportLogs: vi.fn().mockReturnValue(5),
}));

const sampleSource: NewsSource = {
  id: 'prothom-alo',
  name: 'প্রথম আলো',
  url: 'https://www.prothomalo.com/feed',
  homepage: 'https://www.prothomalo.com',
  color: '#006a4e',
};

const baseSettings: AppSettings = {
  sources: [sampleSource],
  enabledSources: ['prothom-alo'],
  theme: 'light',
  fontSize: 16,
  viewDensity: 'comfortable',
  autoRefresh: true,
  refreshInterval: 300000,
  enableClustering: true,
  showSourceReliability: true,
  itemsPerPage: 20,
  defaultCategory: 'All',
  trackReadArticles: true,
  cacheEnabled: true,
  imagePreloading: true,
  fontFamily: 'Inter',
};

describe('Settings component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <Settings
        isOpen={false}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={vi.fn()}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders tabs and switches between Sources, Appearance, Behavior, and Data', async () => {
    const user = userEvent.setup();
    render(
      <Settings
        isOpen={true}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={vi.fn()}
      />
    );

    expect(screen.getByText('সেটিংস')).toBeTruthy();
    expect(screen.getByText('নতুন সংবাদ উৎস যোগ করুন')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'চেহারা' }));
    expect(screen.getByText(/ফন্ট সাইজ/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'আচরণ' }));
    expect(screen.getByText('স্বয়ংক্রিয় রিফ্রেশ')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'ডেটা' }));
    expect(screen.getByText('ক্যাশ ম্যানেজমেন্ট')).toBeTruthy();
    expect(screen.getByText('ডায়াগনস্টিক লগ')).toBeTruthy();
  });

  it('discovers a new source and allows adding it to the list', async () => {
    const user = userEvent.setup();
    const onUpdateSettings = vi.fn();
    vi.mocked(newsService.discoverSource).mockResolvedValue({
      id: 'kalerkantho',
      name: 'কালের কণ্ঠ',
      url: 'https://www.kalerkantho.com/rss.xml',
      homepage: 'https://www.kalerkantho.com',
      color: '#dc2626',
      fetchMode: 'rss',
      articleCount: 12,
      sampleHeadlines: ['শিরোনাম ১'],
      availableFeeds: [],
    });

    render(
      <Settings
        isOpen={true}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={onUpdateSettings}
      />
    );

    const input = screen.getByPlaceholderText(/ওয়েবসাইট বা সরাসরি RSS লিংক/);
    await user.type(input, 'kalerkantho.com');
    await user.click(screen.getByRole('button', { name: /যাচাই করুন/ }));

    await waitFor(() => {
      expect(newsService.discoverSource).toHaveBeenCalled();
    });
    expect(await screen.findByText(/উৎস পাওয়া গেছে/)).toBeTruthy();
  });

  it('exports diagnostic logs from the Data tab', async () => {
    const user = userEvent.setup();
    render(
      <Settings
        isOpen={true}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'ডেটা' }));
    await user.click(screen.getByRole('button', { name: /লগ এক্সপোর্ট করুন/ }));

    expect(exportLogsModule.exportLogs).toHaveBeenCalledTimes(1);
  });

  it('allows configuring news pull and database retention days from the Data tab', async () => {
    const user = userEvent.setup();
    const onSettingsChange = vi.fn();
    render(
      <Settings
        isOpen={true}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={onSettingsChange}
      />
    );

    await user.click(screen.getByRole('button', { name: 'ডেটা' }));
    expect(screen.getByText(/সংবাদ সংগ্রহ ও ডেটাবেস সংরক্ষণ: 3 দিন/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '7 দিন' }));
    expect(onSettingsChange).toHaveBeenCalledWith(
      expect.objectContaining({ newsRetentionDays: 7 })
    );
    expect(screen.getByText(/সংবাদ সংগ্রহ ও ডেটাবেস সংরক্ষণ: 7 দিন/)).toBeTruthy();
  });

  it('displays the current app version and check-for-updates button in the modal footer', async () => {
    const user = userEvent.setup();
    render(
      <Settings
        isOpen={true}
        onClose={vi.fn()}
        currentSettings={baseSettings}
        onSettingsChange={vi.fn()}
      />
    );

    expect(screen.getByText(`সংস্করণ v${packageJson.version}`)).toBeTruthy();

    const checkBtn = screen.getByRole('button', { name: /আপডেট পরীক্ষা করুন/ });
    await user.click(checkBtn);

    expect(await screen.findByText('আপনি সর্বশেষ সংস্করণ ব্যবহার করছেন')).toBeTruthy();
  });
});
