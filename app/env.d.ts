// Secrets and optional variables supplied via .dev.vars locally or `wrangler secret put` in deployed environments.
interface SocoSecrets {
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  /** Non-production only: point the Stripe SDK at stripe-mock or an isolated test double (host:port). */
  STRIPE_API_HOST?: string;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  APP_URL?: string;
}
declare namespace Cloudflare {
  interface Env extends SocoSecrets {}
}
interface Env extends SocoSecrets {}
