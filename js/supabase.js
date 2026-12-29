// ==========================================================
// Boncoeur Family — Supabase connection
//
// Creates the one client every other script uses. Named
// "supabaseClient" so it doesn't clash with the "supabase" global
// from the CDN script. Load js/config.js first.
// ==========================================================

const supabaseClient = supabase.createClient(APP_CONFIG.url, APP_CONFIG.key);
