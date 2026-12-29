// ==========================================================
// Boncoeur Family — Which Supabase project to use
//
// On this computer the app talks to the local Supabase started with
// "npx supabase@3.8.0 start". Anywhere else it uses the production
// values, which must be filled in before deploying.
//
// Both values are public by design. Row Level Security is what
// protects the data. NEVER put a "secret" or "service_role" key here.
// ==========================================================

const PRODUCTION_CONFIG = {
  url: "https://gujgxvdergajgylunhrv.supabase.co",
  key: "sb_publishable_dU8IQTe3a5SavMBNCcwZFg_QwqNnU4l",
};

const LOCAL_CONFIG = {
  url: "http://127.0.0.1:54321",
  key: "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH",
};

const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);
const APP_CONFIG = isLocal ? LOCAL_CONFIG : PRODUCTION_CONFIG;
