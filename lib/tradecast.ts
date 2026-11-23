/**
 * Tradecast is its own area (migration 0064, decided with the user 2026-10-28): its projects
 * (/tradecast) and Bug Library (/tradecast/library) are kept apart from the Android/iOS ones.
 * Underneath it is a third value of projects / base_page / roles .platform, so the platform
 * visibility rules (0034) decide who sees it: a Tradecast role sees only Tradecast, Android
 * and iOS developers never see it, admins and QA see everything.
 *
 * Web Tradecast (migration 0077, asked by the user 2026-11-23) is a second separate area built
 * the same way: platform 'web_tradecast', its own projects (/web-tradecast) and sidebar section,
 * its own role, and its own Bug Library (/web-tradecast/library, migration 0078).
 */
export const TRADECAST = "tradecast";
export const WEB_TRADECAST = "web_tradecast";

/** Platforms with their own area, kept out of the main (Android/iOS) projects and Bug Library. */
export const SEPARATE_AREAS = [TRADECAST, WEB_TRADECAST] as const;

export const isTradecast = (p: { platform: string | null }) => p.platform === TRADECAST;
export const isWebTradecast = (p: { platform: string | null }) => p.platform === WEB_TRADECAST;
/** A project of a separate area (Tradecast or Web Tradecast), not a main Android/iOS one. */
export const isSeparateArea = (p: { platform: string | null }) =>
  (SEPARATE_AREAS as readonly string[]).includes(p.platform ?? "");

/** Can this person open the Tradecast area? (userPlatform: user_platform(), null = every platform) */
export const seesTradecast = (userPlatform: string | null) => userPlatform === null || userPlatform === TRADECAST;

/** Can this person open the Web Tradecast area? */
export const seesWebTradecast = (userPlatform: string | null) => userPlatform === null || userPlatform === WEB_TRADECAST;

/** Can this person open the main (Android/iOS) projects and Bug Library? */
export const seesMain = (userPlatform: string | null) => !(SEPARATE_AREAS as readonly string[]).includes(userPlatform ?? "");

/** Where someone limited to one separate area lands instead of the main projects list. */
export const areaHome = (userPlatform: string | null) =>
  userPlatform === WEB_TRADECAST ? "/web-tradecast" : userPlatform === TRADECAST ? "/tradecast" : "/projects";
