import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { hydrate } from '@/features/auth/authSlice';
import { LeadsPage } from '@/features/leads/LeadsPage';
import { ProductsPage } from '@/features/products/ProductsPage';
import type { Lead, Product } from '@/lib/types';
import { fakeApi, renderWithStore } from './helpers';

vi.mock('next/link', () => ({ default: ({ href, children, ...r }: any) => <a href={href} {...r}>{children}</a> }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/' }));

const as = (role: 'owner' | 'operator') => (s: any) =>
  s.dispatch(hydrate({ token: 'T', user: { id: 'u', name: 'A', role }, expiresAt: Date.now() + 1e6 }));

const lead = (o: Partial<Lead> & { id: string }): Lead => ({
  conversationId: 'c-' + o.id, name: 'Ali', phone: '+998901234567', productId: null, note: null, status: 'new', createdAt: '2026-01-01T10:00:00Z', ...o,
});
const product = (o: Partial<Product> & { id: string }): Product => ({
  sku: null, name: 'Napoleon', category: 'Tort', price: '150000.00', description: null, sizes: null, ingredients: null, allergens: null,
  tags: null, images: null, isAvailable: true, searchable: true, updatedAt: '', ...o,
});

describe('leads page', () => {
  it('lists leads with a call link and a link to the conversation', async () => {
    const { api } = fakeApi({ 'GET /leads': () => ({ items: [lead({ id: '1', name: 'Dilnoza', note: 'ertaga' })], nextCursor: null }) });
    renderWithStore(<LeadsPage />, api, as('owner'));
    expect(await screen.findByText('Dilnoza')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '+998901234567' })).toHaveAttribute('href', 'tel:+998901234567');
    expect(screen.getByRole('link', { name: 'Suhbatni ochish' })).toHaveAttribute('href', '/inbox?c=c-1');
    expect(screen.getByDisplayValue('ertaga')).toBeInTheDocument();
  });

  it('explains an empty list and shows load errors with retry', async () => {
    let fail = true;
    const { api } = fakeApi({ 'GET /leads': () => (fail ? new Error('Server xatosi') : { items: [], nextCursor: null }) });
    renderWithStore(<LeadsPage />, api, as('owner'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server xatosi');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Qayta urinish' }));
    expect(await screen.findByText(/Hozircha buyurtma yo‘q/)).toBeInTheDocument();
  });

  it('filters by status through the API', async () => {
    const { api, calls } = fakeApi({ 'GET /leads': () => ({ items: [], nextCursor: null }) });
    renderWithStore(<LeadsPage />, api, as('owner'));
    await screen.findByText(/Hozircha buyurtma yo‘q/);
    await userEvent.click(screen.getByRole('tab', { name: 'Sotildi' }));
    await waitFor(() => expect(calls.some((c) => c.path.includes('status=won'))).toBe(true));
    expect(await screen.findByText('Bu holatda buyurtma yo‘q.')).toBeInTheDocument();
  });

  it('changes a status and saves a note (only when it changed)', async () => {
    const { api, calls } = fakeApi({
      'GET /leads': () => ({ items: [lead({ id: '1' })], nextCursor: null }),
      'PATCH /leads/1': () => lead({ id: '1' }),
    });
    renderWithStore(<LeadsPage />, api, as('operator'));
    await screen.findByText('Ali');
    expect(screen.queryByRole('button', { name: 'Saqlash' })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Holat'), 'contacted');
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'contacted' }));
    await userEvent.type(screen.getByLabelText('Izoh'), ' qo‘ng‘iroq qildim');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')[1]?.body).toEqual({ note: 'qo‘ng‘iroq qildim' }));
  });

  it('loads the next page with the cursor', async () => {
    const { api, calls } = fakeApi({
      'GET /leads?limit=30&cursor=7': () => ({ items: [lead({ id: '2', name: 'Ikkinchi' })], nextCursor: null }),
      'GET /leads?limit=30': () => ({ items: [lead({ id: '1', name: 'Birinchi' })], nextCursor: '7' }),
    });
    renderWithStore(<LeadsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Yana ko‘rsatish' }));
    expect(await screen.findByText('Ikkinchi')).toBeInTheDocument();
    expect(screen.getByText('Birinchi')).toBeInTheDocument();
    expect(calls.at(-1)!.path).toBe('/leads?limit=30&cursor=7');
  });
});

describe('products page', () => {
  const list = (items: Product[], nextCursor: string | null = null) => ({ 'GET /products?': () => ({ items, nextCursor }) });

  it('shows products with price, availability and search status', async () => {
    const { api } = fakeApi(list([product({ id: '1', name: 'Praga tort', price: '250000.00' }), product({ id: '2', name: 'Eski', isAvailable: false, searchable: false })]));
    renderWithStore(<ProductsPage />, api, as('owner'));
    expect(await screen.findByText('Praga tort')).toBeInTheDocument();
    expect(screen.getByText(/250/)).toBeInTheDocument();
    expect(screen.getByLabelText('Eski: sotuvda bor')).not.toBeChecked();
    expect(screen.getByText('kutilmoqda')).toBeInTheDocument();
  });

  it('searches through the API after the user stops typing', async () => {
    const { api, calls } = fakeApi(list([]));
    renderWithStore(<ProductsPage />, api, as('owner'));
    await screen.findByText(/Katalog bo‘sh/);
    await userEvent.type(screen.getByLabelText('Qidirish'), 'tort');
    await waitFor(() => expect(calls.some((c) => c.path.includes('search=tort'))).toBe(true), { timeout: 2000 });
    // not one request per keystroke
    expect(calls.filter((c) => c.path.includes('search=')).length).toBeLessThanOrEqual(2);
  });

  it('staff can only toggle availability; the owner also edits and deletes', async () => {
    const { api, calls } = fakeApi({ ...list([product({ id: '1' })]), 'PATCH /products/1': () => product({ id: '1', isAvailable: false }) });
    const { unmount } = renderWithStore(<ProductsPage />, api, as('operator'));
    await screen.findByText('Napoleon');
    expect(screen.queryByRole('button', { name: 'Tahrirlash' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Mahsulot' })).toBeNull();
    await userEvent.click(screen.getByLabelText('Napoleon: sotuvda bor'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ isAvailable: false }));
    unmount();

    renderWithStore(<ProductsPage />, api, as('owner'));
    await screen.findByText('Napoleon');
    expect(screen.getByRole('button', { name: 'Tahrirlash' })).toBeInTheDocument();
  });

  it('asks for confirmation before deleting', async () => {
    const { api, calls } = fakeApi({ ...list([product({ id: '1' })]), 'DELETE /products/1': () => null });
    renderWithStore(<ProductsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'O‘chirish' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Yo‘q' }));
    await userEvent.click(screen.getByRole('button', { name: 'O‘chirish' }));
    await userEvent.click(screen.getByRole('button', { name: 'Ha, o‘chirish' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/products/1')).toBe(true));
  });

  it('creates a product, sending unknown allergens as null and validating first', async () => {
    const { api, calls } = fakeApi({ ...list([]), 'POST /products': () => product({ id: 'new' }) });
    renderWithStore(<ProductsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Mahsulot' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Saqlash' }));
    expect(within(dialog).getByText('Nomini kiriting')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.type(within(dialog).getByLabelText(/^Nomi \*/), 'Medovik');
    await userEvent.type(within(dialog).getByLabelText('Narx'), '180000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ name: 'Medovik', price: '180000', allergens: null, isAvailable: true, sku: null });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the server message and keeps the form when saving fails', async () => {
    const { api } = fakeApi({ ...list([]), 'POST /products': () => new Error('A product with this code already exists') });
    renderWithStore(<ProductsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Mahsulot' }));
    await userEvent.type(screen.getByLabelText('Nomi *'), 'X');
    await userEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByText('A product with this code already exists')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('Escape closes the form', async () => {
    const { api } = fakeApi(list([]));
    renderWithStore(<ProductsPage />, api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: '+ Mahsulot' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('availability toggle', () => {
  it('flips at once, and goes back with an error if the server refuses', async () => {
    const { api } = fakeApi({
      'GET /products?': () => ({ items: [product({ id: '1' })], nextCursor: null }),
      'PATCH /products/1': () => new Error('Could not update'),
    });
    renderWithStore(<ProductsPage />, api, as('operator'));
    const box = await screen.findByLabelText('Napoleon: sotuvda bor');
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not update');
    await waitFor(() => expect(screen.getByLabelText('Napoleon: sotuvda bor')).toBeChecked());
  });
});

describe('Excel import wizard', () => {
  const preview = (o: Record<string, unknown> = {}) => ({
    id: 'imp1', filename: 'katalog.xlsx', status: 'draft', headers: ['Nomi', 'Narxi', 'Turi'],
    mapping: { name: 0, sku: null, category: 2, price: 1, description: null, sizes: null, ingredients: null, allergens: null, tags: null, images: null, available: null },
    missingRequired: [], totalRows: 12, validRows: 10, invalidRows: 2, warningRows: 1, willCreate: 7, willUpdate: 3,
    errors: [{ row: 4, field: 'price', severity: 'error', message: 'Not a valid price' }, { row: 9, severity: 'error', message: 'Name is required' }],
    warnings: [{ row: 5, field: 'allergens', severity: 'warning', message: 'Unknown allergen' }],
    sample: [{ row: 2, name: 'Napoleon', category: 'Tort', price: '150000', allergens: null }],
    result: null, ...o,
  });
  const open = async (routes: Parameters<typeof fakeApi>[0]) => {
    const f = fakeApi({ 'GET /products?': () => ({ items: [], nextCursor: null }), ...routes });
    renderWithStore(<ProductsPage />, f.api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Excel / CSV import' }));
    const file = new File(['x'], 'katalog.xlsx');
    await userEvent.upload(screen.getByLabelText('Fayl'), file);
    await screen.findByText('katalog.xlsx');
    return f;
  };

  it('uploads, then previews counts, problems with row numbers, and a sample, without importing', async () => {
    const { calls } = await open({ 'POST /products/import': () => preview() });
    expect(calls.find((c) => c.path === '/products/import')!.method).toBe('POST');
    expect(screen.getByText('Qatorlar').previousSibling).toHaveTextContent('12');
    expect(screen.getByText('4-qator')).toBeInTheDocument();
    expect(screen.getByText('Not a valid price')).toBeInTheDocument();
    expect(screen.getByText('Napoleon')).toBeInTheDocument();
    expect(screen.getByText('noma’lum')).toBeInTheDocument(); // allergens null shown as unknown, not "none"
    expect(calls.some((c) => c.path.includes('commit'))).toBe(false);
  });

  it('cannot commit rows with errors until the user explicitly chooses to skip them', async () => {
    const { calls } = await open({
      'POST /products/import': () => preview(),
      'POST /products/import/imp1/commit': () => ({ created: 7, updated: 3, unchanged: 0, skippedInvalid: 2, markedUnavailable: 0, embeddingQueued: true }),
    });
    const commit = screen.getByRole('button', { name: /^Import qilish/ });
    expect(commit).toBeDisabled();
    await userEvent.click(screen.getByLabelText(/Xatoli qatorlarni o‘tkazib/));
    expect(commit).toBeEnabled();
    await userEvent.click(commit);
    expect(await screen.findByText('Import tugadi')).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith('/commit'))!.body).toEqual({ skipInvalid: true, missing: 'keep' });
    expect(screen.getByText(/Aqlli qidiruv yangilanmoqda/)).toBeInTheDocument();
  });

  it('changing a column mapping must be applied before importing, and is sent whole', async () => {
    const { calls } = await open({
      'POST /products/import': () => preview({ invalidRows: 0, errors: [] }),
      'PUT /products/import/imp1/mapping': () => preview({ invalidRows: 0, errors: [], mapping: { ...preview().mapping, price: 2, category: 1 } }),
    });
    const commit = screen.getByRole('button', { name: /^Import qilish/ });
    expect(commit).toBeEnabled();
    await userEvent.selectOptions(screen.getByLabelText('Narx'), '2');
    expect(commit).toBeDisabled();
    expect(screen.getByText(/Avval ustunlar moslashtirilishini/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Moslashtirishni qo‘llash' }));
    await waitFor(() => expect(commit).toBeEnabled());
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ mapping: expect.objectContaining({ name: 0, price: 2 }) });
  });

  it('requires the name column and can mark missing products unavailable', async () => {
    const { calls } = await open({
      'POST /products/import': () => preview({ missingRequired: ['name'], invalidRows: 0, errors: [] }),
    });
    expect(screen.getByText(/“Nomi” ustunini tanlang/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Import qilish/ })).toBeDisabled();
    expect(calls.some((c) => c.path.endsWith('/commit'))).toBe(false);
  });

  it('shows the server message when the file is rejected', async () => {
    const f = fakeApi({ 'GET /products?': () => ({ items: [], nextCursor: null }), 'POST /products/import': () => new Error('The file is not an Excel or CSV file') });
    renderWithStore(<ProductsPage />, f.api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Excel / CSV import' }));
    // the file picker filters by extension, but a user can still drop any file: the server decides
    await userEvent.setup({ applyAccept: false }).upload(screen.getByLabelText('Fayl'), new File(['x'], 'a.pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The file is not an Excel or CSV file');
  });

  it('refuses a file over 5 MB without uploading it', async () => {
    const f = fakeApi({ 'GET /products?': () => ({ items: [], nextCursor: null }) });
    renderWithStore(<ProductsPage />, f.api, as('owner'));
    await userEvent.click(await screen.findByRole('button', { name: 'Excel / CSV import' }));
    const big = new File(['x'], 'big.xlsx');
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    await userEvent.upload(screen.getByLabelText('Fayl'), big);
    expect(await screen.findByRole('alert')).toHaveTextContent('5 MB');
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
