/**
 * The one place the API layer leaves the SPA for the login page.
 *
 * A full navigation, not a router push: the client lives outside the React
 * tree, and a reload also drops every in-memory query that was cached under
 * the dead session. Split out of client.ts so a unit test can observe the
 * redirect -- jsdom does not implement assigning `window.location.href`.
 */
export function redirectToLogin(): void {
  window.location.href = '/login';
}
