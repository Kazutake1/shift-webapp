// Isolated migration fixture only. No network identity or production credential.
export const APP_MODE='fixture';
export const SUPABASE_URL=typeof globalThis.location?.origin==='string'?globalThis.location.origin+'/__migration_fixture':'https://migration-fixture.invalid';
export const SUPABASE_PUBLISHABLE_KEY='FICTIONAL_FIXTURE_ONLY';
