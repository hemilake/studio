// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import MobileSettingsTab from '@/modules/settings/tabs/MobileSettingsTab';
import { api } from '@/shared/api';
import { encodeQrCode } from '@/modules/settings/qrCode';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => (values ? `${key} ${Object.values(values).join(' ')}` : key),
    i18n: { language: 'en' },
  }),
}));

const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), {
  headers: { 'Content-Type': 'application/json' },
});
const device = { id: 'd-1', name: 'My iPhone', model: null, pushEnabled: true, lastSeenAt: '2026-12-26T10:00:00Z' };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('shows a code until the phone gets in, then the phone', async () => {
  const devices = vi.spyOn(api.mobile, 'devices').mockImplementation(async () => json({ devices: [] }));
  vi.spyOn(api.mobile, 'startPairing').mockResolvedValue(
    json({ id: 'p-1', code: 'ABCDE23456', expiresAt: '2026-12-26T10:05:00Z' }),
  );
  const status = vi.spyOn(api.mobile, 'pairingStatus').mockImplementation(async () => json({ status: 'pending', device: null }));

  render(<MobileSettingsTab />);
  await screen.findByText('mobileSettings.noDevices');
  fireEvent.click(screen.getByText('mobileSettings.create'));
  await screen.findByText('ABCDE-23456');
  expect(screen.getByText('mobileSettings.openHere').getAttribute('href'))
    .toBe(`hemilake-studio://pair?u=${encodeURIComponent(window.location.origin)}&c=ABCDE23456`);

  status.mockImplementation(async () => json({ status: 'paired', device }));
  devices.mockImplementation(async () => json({ devices: [device] }));
  await vi.advanceTimersByTimeAsync(2100);
  await screen.findByText('mobileSettings.paired My iPhone');
  await screen.findByText('My iPhone');
});

test('signing a phone out asks first', async () => {
  vi.spyOn(api.mobile, 'devices').mockImplementation(async () => json({ devices: [device] }));
  const revoke = vi.spyOn(api.mobile, 'revokeDevice').mockImplementation(async () => json({ revoked: true }));

  render(<MobileSettingsTab />);
  fireEvent.click(await screen.findByText('mobileSettings.revoke'));
  await screen.findByText('mobileSettings.revokeConfirm My iPhone');
  fireEvent.click(screen.getByText('mobileSettings.revokeCancel'));
  expect(screen.queryByText('mobileSettings.revokeConfirm My iPhone')).toBeNull();
  fireEvent.click(screen.getByText('mobileSettings.revoke'));
  expect(revoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('mobileSettings.revoke'));
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('d-1'));
});

test('the QR grows with the text and refuses what does not fit', () => {
  expect(encodeQrCode('hi')).toHaveLength(21);
  expect(encodeQrCode('x'.repeat(213))).toHaveLength(57);
  expect(() => encodeQrCode('x'.repeat(214))).toThrow();
  // The three finder patterns, which is how a camera finds the code at all.
  const rows = encodeQrCode('hemilake-studio://pair');
  const last = rows.length - 1;
  expect([rows[0][0], rows[3][3], rows[1][1], rows[0][last], rows[last][0]]).toEqual([true, true, false, true, true]);
});
