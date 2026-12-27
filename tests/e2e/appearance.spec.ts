import { test, expect, Page, APIRequestContext } from '@playwright/test';

/**
 * E2E-Test: Erscheinungsbild (Skins, Logo, Umgebungs-Badge)
 *
 *   1. GET /api/appearance ist öffentlich (ohne Login) und liefert Defaults
 *   2. UI: Einstellungen → Tab „Erscheinungsbild": Skin=DLRG + Badge setzen
 *      → html[data-skin], body-Farbe, Badge sichtbar, Persistenz via API
 *   3. API-Validierung: unbekannter Skin -> 400; unzulässige Logo-URL -> 400
 *   4. Logo (Data-URI, ohne Netzwerk) in Seitenleiste + Anmeldeseite;
 *      Badge ist auch ohne Anmeldung sichtbar (neuer Browser-Kontext)
 *
 * Die SQLite-DB wird mit anderen Spec-Dateien geteilt: beforeAll/afterAll
 * setzen die Erscheinangs-Defaults zurück (Skin moon, Badge/Logo leer).
 */

const API = 'http://localhost:8000/api';
import { E2E_USER, E2E_PASS } from './credentials';
import { ensureFirstUser } from './helpers';

// 1×1-Pixel-PNG (rot) als Data-URI: Testet die Logo-Einbindung ohne Netzwerk.
const RED_PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const MOON_900 = 'rgb(12, 74, 110)'; // --c-moon-900 des moon-Skins
const DLRG_900 = 'rgb(40, 6, 9)'; // --c-moon-900 des dlrg-Skins

async function ensureLoggedIn(page: Page): Promise<string> {
  await page.goto('/');

  const setupLink = page.locator('#setup-link');
  if (await setupLink.isVisible().catch(() => false)) {
    await setupLink.click();
    await expect(page).toHaveURL(/\/setup/, { timeout: 5_000 });
    await page.fill('#setup-username', E2E_USER);
    await page.fill('#setup-password', E2E_PASS);
    await page.click('#setup-button');
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
  }

  const loggedIn = page.getByText('Sie sind bereits eingeloggt');
  if (await loggedIn.isVisible().catch(() => false)) {
    await page.getByRole('link', { name: 'Zum Dashboard' }).click();
  } else {
    await page.locator('#username').fill(E2E_USER);
    await page.locator('#password').fill(E2E_PASS);
    await page.locator('#password').press('Enter');
  }
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 10_000 });

  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  expect(token, 'Kein Token im localStorage').toBeTruthy();
  return token!;
}

async function apiLogin(request: APIRequestContext, username: string, password: string): Promise<string> {
  const res = await request.post(`${API}/login`, {
    form: { username, password },
  });
  expect(res.status(), 'Login fehlgeschlagen').toBe(200);
  const body: any = await res.json();
  expect(body.access_token, 'Kein Token im Login-Response').toBeTruthy();
  return body.access_token;
}

async function resetAppearance(request: APIRequestContext): Promise<void> {
  const token = await apiLogin(request, E2E_USER, E2E_PASS);
  const res = await request.put(`${API}/settings`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { settings: { 'ui.skin': 'moon', 'ui.logo_url': null, 'ui.env_badge': null } },
  });
  expect(res.status(), 'Reset der Erscheinangs-Defaults fehlgeschlagen').toBe(200);
}

test.describe('Erscheinungsbild: Skins, Logo, Umgebungs-Badge', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ request }) => {
    await ensureFirstUser(request);
    await resetAppearance(request);
  });

  test.afterAll(async ({ request }) => {
    await resetAppearance(request);
  });

  test('1. GET /api/appearance ist öffentlich und liefert Defaults', async ({ request }) => {
    // Ohne Authorization-Header: genau das ist der Punkt (Anmeldeseite).
    const res = await request.get(`${API}/appearance`);
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.skin).toBe('moon');
    expect(body.logo_url).toBe('');
    expect(body.env_badge).toBe('');
  });

  test('2. UI: Skin DLRG + Badge setzen – wirkt sofort und wird persistiert', async ({ page, request }) => {
    await ensureLoggedIn(page);
    await page.goto('/settings');
    await page.click('#tab-appearance');

    await page.selectOption('#setting-ui-skin', 'dlrg');
    await page.fill('#setting-ui-env-badge', 'TESTSYSTEM');
    await page.click('#settings-save-button');
    await expect(page.getByText('Einstellungen gespeichert.')).toBeVisible();

    // <html data-skin="dlrg"> + body-Hintergrund = DLRG-Ton 900
    const skin = await page.evaluate(() => document.documentElement.dataset.skin);
    expect(skin).toBe('dlrg');
    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bodyBg).toBe(DLRG_900);

    // Umgebungs-Badge prominent sichtbar (App-weit, hier auf /settings)
    await expect(page.locator('#env-badge')).toBeVisible();
    await expect(page.locator('#env-badge')).toHaveText('TESTSYSTEM');

    // Persistenz über die API (Admin-Sicht liefert die Werte zurück)
    const token = await apiLogin(request, E2E_USER, E2E_PASS);
    const res = await request.get(`${API}/appearance`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status()).toBe(200);
    const body: any = await res.json();
    expect(body.skin).toBe('dlrg');
    expect(body.env_badge).toBe('TESTSYSTEM');
  });

  test('3. API-Validierung: unbekannter Skin -> 400; unzulässige Logo-URL -> 400', async ({ request }) => {
    const token = await apiLogin(request, E2E_USER, E2E_PASS);
    const headers = { Authorization: `Bearer ${token}` };

    const badSkin = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { 'ui.skin': 'neon' } },
    });
    expect(badSkin.status()).toBe(400);
    const detail: any = await badSkin.json();
    expect(String(detail.detail)).toContain('Skin');

    const badLogo = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { 'ui.logo_url': 'ftp://beispiel.de/logo.png' } },
    });
    expect(badLogo.status()).toBe(400);

    // Gültige Varianten werden akzeptiert: Pfad und Data-URI
    const okLogo = await request.put(`${API}/settings`, {
      headers,
      data: { settings: { 'ui.logo_url': RED_PX } },
    });
    expect(okLogo.status()).toBe(200);
  });

  test('4. Logo erscheint in Seitenleiste + Anmeldeseite; Badge auch ohne Anmeldung', async ({ page, browser }) => {
    // Logo ist durch Test 3 bereits als Data-URI gesetzt (ui.logo_url).
    await ensureLoggedIn(page);
    await expect(page.locator('#sidebar-logo')).toBeVisible();
    await expect(page.locator('#sidebar-logo')).toHaveAttribute('src', RED_PX);

    // frischer Browser-Kontext ohne Token -> Anmeldeseite:
    // Badge und Logo sind öffentlich sichtbar (Erscheinung ist keine Geheimnis)
    const ctx = await browser.newContext();
    const anon = await ctx.newPage();
    await anon.goto('/login');
    await expect(anon.locator('#env-badge')).toBeVisible();
    await expect(anon.locator('#env-badge')).toHaveText('TESTSYSTEM');
    await expect(anon.locator('#login-logo')).toBeVisible();
    await expect(anon.locator('#login-logo')).toHaveAttribute('src', RED_PX);
    await ctx.close();
  });
});
