import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SkipLink, LiveRegion, announce, checkColorContrast } from './accessibility';

describe('accessibility utilities', () => {
  it('renders SkipLink targeting #main-content', () => {
    render(<SkipLink />);
    const link = screen.getByRole('link', { name: 'মূল কন্টেন্টে যান' });
    expect(link.getAttribute('href')).toBe('#main-content');
  });

  it('renders LiveRegion with polite status semantics', () => {
    render(<LiveRegion message="নতুন সংবাদ লোড হয়েছে" />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('নতুন সংবাদ লোড হয়েছে');
    expect(status.getAttribute('aria-live')).toBe('polite');
  });

  it('updates #a11y-announcer text via announce()', () => {
    const el = document.createElement('div');
    el.id = 'a11y-announcer';
    document.body.appendChild(el);

    announce('মডাল খোলা হয়েছে');
    expect(el.textContent).toBe('মডাল খোলা হয়েছে');

    el.remove();
  });

  it('computes WCAG AA/AAA color contrast ratios accurately', () => {
    const high = checkColorContrast('#1a1a2e', '#ffffff');
    expect(high.aa).toBe(true);
    expect(high.aaa).toBe(true);
    expect(high.ratio).toBeGreaterThan(10);

    const low = checkColorContrast('#cccccc', '#ffffff');
    expect(low.aa).toBe(false);
    expect(low.aaa).toBe(false);
  });
});
