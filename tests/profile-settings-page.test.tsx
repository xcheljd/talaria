/**
 * Tests for ProfileSettingsPage React component.
 * Uses @testing-library/react to verify rendering, validation, and interactions.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import { ProfileSettingsPage } from '@/pages/ProfileSettingsPage';
import { ProfileProvider } from '@/contexts/ProfileProvider';
import { ThemeProvider } from '@/contexts/ThemeProvider';

// Mock Radix Select / Radix primitives for jsdom
beforeEach(() => {
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

// Helpers

function renderPage(initialProfile?: Record<string, string>) {
  if (initialProfile) {
    localStorage.setItem('userProfile', JSON.stringify(initialProfile));
  }

  return render(
    <ThemeProvider>
      <ProfileProvider>
        <BrowserRouter>
          <ProfileSettingsPage />
        </BrowserRouter>
      </ProfileProvider>
    </ThemeProvider>
  );
}

// Tests

describe('ProfileSettingsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  // Rendering

  it('renders the profile form with all fields', () => {
    renderPage();

    // Sidebar heading + brand
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByText('Talaria')).toBeTruthy();

    // Check all field labels (some appear in multiple elements)
    expect(screen.queryByText(/Your Name/)).toBeNull();
    expect(screen.queryByText(/Job Title/)).toBeNull();
    expect(screen.queryByText(/Company Email/)).toBeNull();
    expect(screen.queryByText(/Store Name/)).toBeNull();
    expect(
      screen.getAllByText(/Shopping Center Name/).length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Store Address/).length).toBeGreaterThanOrEqual(
      1
    );
    expect(
      screen.getAllByText(/Google Plus Code/).length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Store Phone/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Store Email/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Store Hours/).length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(/Store Directions/).length
    ).toBeGreaterThanOrEqual(1);
  });

  it('renders the preferences section with palette selectors', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    expect(screen.getByText(/Light Mode Color Palette/i)).toBeTruthy();
    expect(screen.getByText(/Dark Mode Color Palette/i)).toBeTruthy();
    expect(screen.getByText(/Download Folder \(Desktop app\)/i)).toBeTruthy();
  });

  it('renders action buttons', () => {
    renderPage();

    expect(
      screen.getByRole('button', { name: /^Save( Profile)?$/i })
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Export/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Import/i })).toBeTruthy();
  });

  // Validation

  it('shows validation errors when submitting empty form', async () => {
    const user = userEvent.setup();
    renderPage();

    const submitButton = screen.getByRole('button', {
      name: /^Save( Profile)?$/i,
    });
    await user.click(submitButton);

    // Zod validation should trigger errors for required fields
    await waitFor(() => {
      const errorMessages = screen.queryAllByText(/is required/i);
      expect(errorMessages.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('lists summary errors in page order, not the order fields were touched', async () => {
    const user = userEvent.setup();
    const { container } = renderPage();
    const field = (name: string) =>
      container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

    // Touch the fields bottom-up, leaving each one invalid.
    await user.type(field('storeEmail'), 'a');
    await user.clear(field('storeEmail'));
    await user.type(field('companyName'), 'a');
    await user.clear(field('companyName'));
    await user.click(
      screen.getByRole('button', { name: /^Save( Profile)?$/i })
    );

    const summary = await screen.findByText(
      /Please complete all required fields/
    );
    expect(summary).toHaveTextContent(
      'Company name is required, Phone must have 10 digits, Invalid email format'
    );
  });

  // Profile Pre-fill

  it('pre-fills form with saved profile data', () => {
    renderPage({
      storeLocation: 'the Orlando Premium Outlets',
      storePhone: '555-123-4567',
      storeEmail: 'orlando@example.com',
      storeHours: 'Mon-Sat: 10AM-8PM | Sun: 10AM-7PM',
    });

    const centerInput = screen.getByPlaceholderText(
      /Downtown Shopping Center/i
    ) as HTMLInputElement;
    expect(centerInput.value).toBe('the Orlando Premium Outlets');
  });

  // Save

  it('saves profile to localStorage on valid submit', async () => {
    const user = userEvent.setup();
    renderPage();

    // Fill in required fields
    const companyNameInput = screen.getByPlaceholderText(/Acme Inc\./i);
    await user.type(companyNameInput, 'Acme Inc.');

    const centerInput = screen.getByPlaceholderText(
      /Downtown Shopping Center/i
    );
    await user.type(centerInput, 'the Mall');

    const storePhoneInput = screen.getByPlaceholderText(/555-123-4567/i);
    await user.type(storePhoneInput, '5551234567');

    const storeEmailInput = screen.getByPlaceholderText(/store@company.com/i);
    await user.type(storeEmailInput, 'store@acme.com');

    // Submit
    const submitButton = screen.getByRole('button', {
      name: /^Save( Profile)?$/i,
    });
    await user.click(submitButton);

    await waitFor(() => {
      expect(screen.getByText(/Profile saved successfully/i)).toBeTruthy();
    });

    // Check localStorage
    const saved = JSON.parse(localStorage.getItem('userProfile') || '{}');
    expect('employeeName' in saved).toBe(false);
    expect(saved.storeLocation).toBe('the Mall');
    expect(saved.companyName).toBe('Acme Inc.');
  });

  it('saves without a shopping center (the field is optional)', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByPlaceholderText(/Acme Inc\./i), 'Acme Inc.');
    await user.type(screen.getByPlaceholderText(/555-123-4567/i), '5551234567');
    await user.type(
      screen.getByPlaceholderText(/store@company.com/i),
      'store@acme.com'
    );
    await user.click(
      screen.getByRole('button', { name: /^Save( Profile)?$/i })
    );

    await waitFor(() => {
      expect(screen.getByText(/Profile saved successfully/i)).toBeTruthy();
    });
    const saved = JSON.parse(localStorage.getItem('userProfile') || '{}');
    expect(saved.storeLocation ?? '').toBe('');
  });

  // Export

  it('exports profile as JSON file', async () => {
    const user = userEvent.setup();
    const createObjectURLSpy = vi.fn(() => 'blob:mock-url');
    const revokeObjectURLSpy = vi.fn();
    globalThis.URL.createObjectURL = createObjectURLSpy;
    globalThis.URL.revokeObjectURL = revokeObjectURLSpy;

    renderPage({
      storeName: 'Test Store',
      storeLocation: 'the Test Location',
      storePhone: '5551234567',
      storeEmail: 'test@store.com',
      storeHours: 'Mon-Sat: 10AM-8PM',
    });

    const exportButton = screen.getByRole('button', { name: /Export/i });
    await user.click(exportButton);

    expect(createObjectURLSpy).toHaveBeenCalled();
  });

  // Import Dialog

  it('opens import dialog when Import button is clicked', async () => {
    const user = userEvent.setup();
    renderPage();

    const importButton = screen.getByRole('button', { name: /Import/i });
    await user.click(importButton);

    await waitFor(() => {
      expect(screen.getByText('Import Profile')).toBeTruthy();
      expect(screen.getByText(/Select a JSON file/i)).toBeTruthy();
    });
  });

  // Download Folder

  it('shows desktop app only message when not in Tauri', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    expect(screen.getByText(/Desktop app only/i)).toBeTruthy();
  });

  // Palette Selectors

  it('renders palette selectors with correct options', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    expect(screen.getByText(/Light Mode Color Palette/i)).toBeTruthy();
    expect(screen.getByText(/Dark Mode Color Palette/i)).toBeTruthy();
  });

  // Sync email preview with app theme

  it('sync-preview-theme switch defaults to on (linked)', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    const sw = screen.getByTestId('sync-preview-theme-switch');
    expect(sw).toBeChecked();
  });

  it('toggling sync-preview-theme persists the choice to localStorage', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    const sw = screen.getByTestId('sync-preview-theme-switch');
    await user.click(sw);

    await waitFor(() => {
      expect(localStorage.getItem('preview.syncTheme')).toBe('false');
    });
    expect(sw).not.toBeChecked();
  });

  it('reflects a saved opt-out (off) on mount', async () => {
    localStorage.setItem('preview.syncTheme', 'false');
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Preferences' }));

    expect(screen.getByTestId('sync-preview-theme-switch')).not.toBeChecked();
  });
});
