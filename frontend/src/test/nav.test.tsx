import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeSession, renderApp } from './render';

/** The names of the main-navigation links that tell assistive technology "you are here". */
const mainNav = () => screen.queryByRole('navigation', { name: 'Main' });
const currentTabs = () => {
  const nav = mainNav();
  if (!nav) return [];
  return within(nav)
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent);
};

describe('the current page in the main navigation', () => {
  it.each([
    ['/', 'Wishes'],
    ['/wishes/w1', 'Wishes'],
    ['/my-wishes', 'My wishes'],
    ['/wishes/w1/claimed', 'My wishes'],
    ['/wishes/w1/status', 'My wishes'],
  ])('a donor on %s is on the "%s" tab, and only that tab', async (path, tab) => {
    renderApp(path, { session: makeSession('donor') });
    await within(await screen.findByRole('navigation', { name: 'Main' })).findByRole('link', {
      name: 'My wishes',
    });
    expect(currentTabs()).toEqual([tab]);
  });

  it.each([
    ['/ngo', 'Dashboard'],
    ['/ngo/upload', 'Upload letters'],
    ['/ngo/wishes', 'Letters'],
    ['/ngo/wishes/w1', 'Letters'],
    ['/ngo/wishes/w1/review', 'Letters'],
    ['/ngo/profile', 'NGO profile'],
  ])('NGO staff on %s are on the "%s" tab, and only that tab', async (path, tab) => {
    renderApp(path, { session: makeSession('ngo') });
    await within(await screen.findByRole('navigation', { name: 'Main' })).findByRole('link', {
      name: 'Dashboard',
    });
    expect(currentTabs()).toEqual([tab]);
  });

  it('has no main navigation for a visitor: the logo already leads to the wishes', () => {
    renderApp('/');
    expect(mainNav()).toBeNull();
  });

  it('marks the Sign in link as current on the sign-in page, and no tab', () => {
    renderApp('/sign-in');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('aria-current', 'page');
    expect(currentTabs()).toEqual([]);
  });

  it('marks no tab on a page that is in none of them', async () => {
    renderApp('/no-such-page', { session: makeSession('donor') });
    await screen.findByRole('navigation', { name: 'Main' });
    expect(currentTabs()).toEqual([]);
  });

  it('does not mark Sign in as current on other pages', () => {
    renderApp('/');
    expect(screen.getByRole('link', { name: 'Sign in' })).not.toHaveAttribute('aria-current');
  });
});
