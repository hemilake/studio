import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import AntigravityAccountsSection from '@/modules/settings/tabs/agents-settings/sections/content/AntigravityAccountsSection';

const calls: { url: string; method: string; body?: unknown }[] = [];
let view: Record<string, unknown>;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));

vi.mock('@/modules/provider-auth', () => ({
  ProviderLoginModal: ({ isOpen, customCommand }: { isOpen: boolean; customCommand?: string }) => (isOpen ? <div data-testid="terminal">{customCommand}</div> : null),
}));

vi.mock('@/shared/api', () => ({
  authenticatedFetch: async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
    const data = method === 'POST'
      ? { account: { label: 'Personal' }, loginCommand: "env HOME='/h/personal' DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent agy" }
      : view;
    return { ok: true, status: 200, json: async () => ({ success: true, data }) };
  },
}));

beforeEach(() => {
  calls.length = 0;
  view = {
    primaryAccountId: 'default',
    canAddAccounts: true,
    accounts: [{
      id: 'default', label: 'Default', enabled: true, isPrimary: true, isDefault: true, exhaustedUntil: null,
      usage: { fetchedAt: 1, signedIn: true, email: 'pablo@example.com', remainingPercent: 40, resetsAt: null, error: null },
    }],
  };
});

test('lists the accounts with their quota and adds one that signs in with its own HOME', async () => {
  render(<AntigravityAccountsSection />);
  await screen.findByText('pablo@example.com');
  await screen.findByText('40%');
  fireEvent.click(screen.getByText('Add account'));
  fireEvent.change(screen.getByPlaceholderText('Name, e.g. Personal'), { target: { value: 'Personal' } });
  fireEvent.click(screen.getByText('Add and sign in'));
  await waitFor(() => assert.match(screen.getByTestId('terminal').textContent ?? '', /HOME='\/h\/personal'.*agy$/));
  assert.deepEqual(calls.find((call) => call.method === 'POST')?.body, { label: 'Personal' });
});

test('on macOS it explains why no account can be added', async () => {
  view = { ...view, canAddAccounts: false };
  render(<AntigravityAccountsSection />);
  await screen.findByText(/Keychain/);
  assert.equal(screen.queryByText('Add account'), null);
});
