declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    BUCKET?: R2Bucket;
    SUPABASE_URL?: string;
    SUPABASE_PUBLISHABLE_KEY?: string;
    SUPABASE_SECRET_KEY?: string;
    ADMIN_EMAILS?: string;
    MODEL_BASE_URL?: string;
    MODEL_NAME?: string;
    MODEL_API_KEY?: string;
  }
}
