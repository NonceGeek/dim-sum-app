import { routing } from "@/i18n/routing";

export type AppLocale = (typeof routing.locales)[number];

export const LOCALE_COOKIE_NAME = "NEXT_LOCALE";
// Same attributes next-intl writes from routing.localeCookie, so both writers agree.
export const LOCALE_COOKIE_OPTIONS = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const };

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === "string" && (routing.locales as readonly string[]).includes(value);
}

/**
 * Where a signed-in user with a saved language should be sent, or null when the
 * request already resolves to that language. Prefixed URLs in another language and
 * unprefixed URLs whose locale cookie disagrees are both moved to the saved one.
 */
export function preferredLocaleRedirectPath(
  pathname: string,
  search: string,
  cookieLocale: string | undefined,
  preferred: AppLocale,
): string | null {
  const pathLocale = routing.locales.find(
    (locale) => pathname === `/${locale}` || pathname.startsWith(`/${locale}/`),
  );
  const rest = pathLocale ? pathname.slice(`/${pathLocale}`.length) || "/" : pathname;
  const current = pathLocale ?? cookieLocale;
  if (current === preferred) return null;
  return `/${preferred}${rest === "/" ? "" : rest}${search}`;
}
