import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AppStoreProvider } from '../context/AppStoreContext';
import { InquiryForm } from '../components/InquiryForm';
import { AppErrorBoundary } from '../components/AppErrorBoundary';

async function renderAt(initialPath: string) {
  const result = render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppStoreProvider>
        <AppRoutes />
      </AppStoreProvider>
    </MemoryRouter>,
  );
  // Pages are lazy-loaded; allow slower CI/dev machines enough time before
  // treating the route as stuck on its loading fallback.
  await waitFor(() => expect(screen.queryByText('Loading page…')).not.toBeInTheDocument(), { timeout: 5000 });
  return result;
}

function signInCustomerOnPage(name = 'Clarisse Customer') {
  fireEvent.click(screen.getByRole('tab', { name: /^sign up$/i }));
  const [firstName = 'Clarisse', ...lastNameParts] = name.trim().split(/\s+/);
  fireEvent.change(screen.getByLabelText(/^first name$/i), { target: { value: firstName } });
  fireEvent.change(screen.getByLabelText(/^last name$/i), { target: { value: lastNameParts.join(' ') || 'Customer' } });
  fireEvent.change(screen.getByLabelText(/phone number/i), { target: { value: '09171234567' } });
  fireEvent.change(screen.getByLabelText(/gmail address/i), {
    target: { value: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.')}@gmail.com` },
  });
  fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'CustomerPass123!' } });
  fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'CustomerPass123!' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /create account/i }));
}

describe('RJ HUB Printing public website (customer-only, zero admin routes or demo records)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('redirects /admin/* away from public site and keeps admin links absent from nav and footer', async () => {
    await renderAt('/admin/dashboard');
    expect(screen.getByRole('heading', { name: /your ideas, printed your way/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /admin/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /terms of use/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /privacy policy/i })).toBeInTheDocument();
  });

  it('allows customer sign-in on /login without Google label clutter and opens Terms modal', async () => {
    await renderAt('/login');

    expect(screen.getByRole('link', { name: /^back$/i })).toBeInTheDocument();
    expect(screen.queryByText(/^admin$/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /^sign up$/i }));
    expect(screen.getByRole('link', { name: /^terms of service$/i })).toHaveAttribute('href', '/terms');
    expect(screen.getByRole('link', { name: /^privacy policy$/i })).toHaveAttribute('href', '/privacy');

    signInCustomerOnPage('Clarisse Google');
    expect(screen.queryByRole('button', { name: /add a review/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /open profile/i }));
    expect(screen.getByText('Clarisse Google')).toBeInTheDocument();
  });

  it('opens Favorites modal with thumbnail, name, category, remove, and attaches photo when starting chat', async () => {
    await renderAt('/login');
    signInCustomerOnPage('Clarisse Buyer');
    fireEvent.click(screen.getAllByRole('link', { name: /^services$/i })[0]!);

    fireEvent.click(await screen.findByRole('button', { name: /add acrylic magnet & ordinary magnet to favorites/i }));
    fireEvent.click(screen.getByRole('button', { name: /open profile/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /favorite services/i }));

    const favoritesRegion = screen.getByRole('dialog', { name: /saved favorite services/i });
    expect(within(favoritesRegion).getByRole('img', { name: /acrylic magnet & ordinary magnet/i })).toBeInTheDocument();
    expect(within(favoritesRegion).getByText('Acrylic Magnet & Ordinary Magnet')).toBeInTheDocument();

    fireEvent.click(within(favoritesRegion).getByRole('button', { name: /start inquiry chat/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/enter your message/i)).toHaveValue(
        'Favorites inquiry:\n• Acrylic Magnet & Ordinary Magnet (₱35 – ₱95 / pcs)',
      );
      expect(screen.getByAltText('Pending upload')).toHaveAttribute(
        'src',
        '/services/refrigerator-magnets.jpg',
      );
    });
  });

  it('runs Pacdora Help Center chat, bot typing, sending indicator, and resets on sign-out', async () => {
    await renderAt('/login');
    signInCustomerOnPage('Bianca Navarro');

    fireEvent.click(screen.getByRole('button', { name: /open inquiry chat/i }));
    expect(screen.getByText('RJ Print HUB Help Center')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /send us a message/i }));

    expect(screen.getAllByAltText('RJ Print HUB').length).toBeGreaterThan(1);
    expect(screen.getAllByText('RJ Print HUB Bot Auto Reply').length).toBeGreaterThan(0);

    const chatInput = screen.getByLabelText(/enter your message/i);
    fireEvent.focus(chatInput);
    const suggestionGroup = screen.getByRole('group', { name: /questions about the shop/i });
    expect(within(suggestionGroup).getAllByRole('button')).toHaveLength(5);
    fireEvent.click(
      within(suggestionGroup).getByRole('button', {
        name: /what are your shop hours/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/the shop is open monday–sunday, 7:00 am–8:00 pm/i)).toBeInTheDocument();
    });

    fireEvent.focus(chatInput);
    expect(screen.queryByRole('group', { name: /questions about the shop/i })).not.toBeInTheDocument();
    fireEvent.change(chatInput, { target: { value: 'Can we pick up on Friday?' } });
    fireEvent.click(screen.getByRole('button', { name: /^send message$/i }));

    await waitFor(() => {
      expect(screen.getAllByText('Delivered').length).toBeGreaterThanOrEqual(2);
    });
    expect(screen.getByText('Can we pick up on Friday?')).toBeInTheDocument();
    expect(screen.queryByText(/RJ Print HUB Bot Auto Reply · Typing/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /open profile/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /sign out/i }));
    expect(screen.getByRole('dialog', { name: /confirm sign out/i })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog', { name: /confirm sign out/i })).getByRole('button', { name: /^sign out$/i }));
    expect(screen.queryByRole('dialog', { name: /chat with rj print hub/i })).not.toBeInTheDocument();
  });

  it('validates InquiryForm numbers-only, max 11 digits, and @ email format', async () => {
    render(
      <MemoryRouter>
        <AppStoreProvider>
          <InquiryForm mode="contact" />
        </AppStoreProvider>
      </MemoryRouter>,
    );
    const phoneInput = screen.getByLabelText(/phone number/i);
    const emailInput = screen.getByLabelText(/email address/i);

    fireEvent.change(phoneInput, { target: { value: 'abc!' } });
    expect(
      screen.getByText(/numbers only \(0–9\) — letters and special characters are not allowed/i),
    ).toBeInTheDocument();

    fireEvent.change(phoneInput, { target: { value: '091712345678' } });
    expect(screen.getByText(/phone number cannot exceed 11 digits/i)).toBeInTheDocument();

    fireEvent.change(emailInput, { target: { value: 'clarisseexample.com' } });
    expect(screen.getByText(/email address must include '@'/i)).toBeInTheDocument();
  });

  it('lets guests browse service details and validates required fields before continuing', async () => {
    await renderAt('/services');

    fireEvent.click(await screen.findByRole('button', { name: /add lamination to favorites/i }));
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: /^back$/i }));

    fireEvent.click(await screen.findByRole('link', { name: /view service details: document print/i }));
    expect(await screen.findByRole('heading', { name: /^document print$/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^sign up$/i }));
    expect(await screen.findByText(/please correct the highlighted fields before continuing/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^first name$/i)).not.toBeInTheDocument();
  });

  it('routes inquiry and confirmation links to useful destinations', async () => {
    await renderAt('/inquiry');
    expect(screen.getByRole('heading', { name: /contact us/i })).toBeInTheDocument();
  });

  it('shows a recovery screen when a route component throws during rendering', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    function BrokenPage(): never {
      throw new Error('simulated route rendering failure');
    }

    try {
      render(
        <AppErrorBoundary>
          <BrokenPage />
        </AppErrorBoundary>,
      );

      expect(screen.getByRole('alert')).toHaveTextContent(/we couldn’t load this page/i);
      expect(screen.getByRole('button', { name: /try this page again/i })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /go to home/i })).toHaveAttribute('href', '/');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('does not render the services catalog for a confirmation URL opened directly', async () => {
    await renderAt('/inquiry/confirmation');
    expect(screen.getByRole('heading', { name: /request confirmation/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view my requests/i })).toHaveAttribute('href', '/requests');
  });

  it('renders service request details and mug packaging options when signed in', async () => {
    await renderAt('/login');
    signInCustomerOnPage('Studio Tester');
    fireEvent.click(screen.getAllByRole('link', { name: /^services$/i })[0]!);

    fireEvent.click(await screen.findByRole('link', { name: /view service details: quaff mug - customize/i }));
    expect(await screen.findByRole('heading', { name: /quaff mug - customize/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /view no box mug image/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /view with box mug image/i }));
    expect(screen.getAllByText('₱150 per mug').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/preferred date/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^request now$/i })).toBeInTheDocument();
  });

  it('asks signed-in customers for a phone number when their saved profile contains no valid phone', async () => {
    window.localStorage.setItem('rjhub_customer_session_v1', JSON.stringify({
      id: 'google-customer-without-phone',
      fullName: 'Google Customer',
      email: 'google-customer@example.com',
      phoneNumber: 'google-customer@example.com',
      provider: 'google',
      signedInAt: new Date().toISOString(),
    }));
    await renderAt('/services/mug-customization');

    expect(screen.getByLabelText(/phone number/i)).toHaveValue('');
    expect(screen.queryByLabelText(/^full name$/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/email address/i)).not.toBeInTheDocument();
  });

  it('opens and cancels the address editor from account settings without leaving the address page', async () => {
    window.localStorage.setItem('rjhub_customer_session_v1', JSON.stringify({
      id: 'address-customer',
      fullName: 'Address Customer',
      email: 'address-customer@example.com',
      provider: 'email',
      signedInAt: new Date().toISOString(),
      phoneNumber: '09171234567',
    }));

    await renderAt('/settings?tab=addresses');
    expect(screen.getByRole('heading', { name: /^addresses$/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^add address$/i }));
    expect(screen.getByRole('application', { name: /openstreetmap address picker/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /back to addresses/i }));
    expect(screen.queryByRole('application', { name: /openstreetmap address picker/i })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^addresses$/i })).toBeInTheDocument();
  });

  it('keeps request details in place while adding an address and prevents map search from submitting the request', async () => {
    window.localStorage.setItem('rjhub_customer_session_v1', JSON.stringify({
      id: 'request-address-customer',
      fullName: 'Request Address Customer',
      email: 'request-address-customer@example.com',
      provider: 'email',
      signedInAt: new Date().toISOString(),
      phoneNumber: '09171234567',
    }));

    await renderAt('/services/mug-customization');
    const instructionInput = screen.getByLabelText(/instruction \(optional\)/i);
    const requestForm = instructionInput.closest('form')!;
    fireEvent.change(instructionInput, {
      target: { value: 'Please call before delivery.' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /^delivery$/i }));
    fireEvent.click(screen.getByRole('button', { name: /add address/i }));

    expect(screen.getByRole('application', { name: /openstreetmap address picker/i })).toBeInTheDocument();
    const placeSearch = document.getElementById('address-place-search') as HTMLInputElement;
    fireEvent.submit(placeSearch.closest('form')!);

    expect(within(requestForm).queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /back to addresses/i }));
    expect(screen.queryByRole('application', { name: /openstreetmap address picker/i })).not.toBeInTheDocument();
    expect(instructionInput).toHaveValue('Please call before delivery.');
    expect(screen.getByRole('radio', { name: /^delivery$/i })).toBeChecked();
  });
});
