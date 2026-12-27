import { expect, APIRequestContext } from '@playwright/test';
import { E2E_USER, E2E_PASS } from './credentials';

const API = 'http://localhost:8000/api';

/**
 * Stellt sicher, dass überhaupt ein Benutzer existiert.
 *
 * CI startet mit frischer SQLite-DB: Der alphabetisch erste Spec, der sich
 * per API anmeldet, bekäme sonst 401, weil der Admin noch nicht angelegt
 * ist (normalerweise legt der UI-Setup-Screen den ersten Benutzer an).
 * Das Backend erlaubt ausnahmsweise das Anlegen des allerersten Benutzers
 * ohne Authentication (POST /api/users) – genau das nutzt dieser Helper.
 *
 * Idempotent: Existiert bereits ein Benutzer (z. B. lokale DB mit Bestand),
 * passiert nichts.
 */
export async function ensureFirstUser(request: APIRequestContext): Promise<void> {
  const res = await request.get(`${API}/first-setup`);
  expect(res.status(), 'GET /api/first-setup fehlgeschlagen').toBe(200);
  const body: any = await res.json();
  if (!body.first_setup) return;
  const created = await request.post(`${API}/users`, {
    data: { username: E2E_USER, password: E2E_PASS, role: 'admin' },
  });
  expect(created.status(), 'Anlegen des ersten Benutzers (Admin) fehlgeschlagen').toBeLessThan(400);
}
