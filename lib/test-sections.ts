import type { RoleLevel } from "@/lib/types/models";
import { canSeeAutomation } from "@/lib/permissions";

/**
 * Three sidebar sections, one kind of bug each (2026-11-26, decided with the user). The bugs stay
 * in the house's one project, so routing, developers, versions and emails don't change; each
 * section lists every app and its page shows only that kind (the project's Bugs page still shows
 * them all).
 *  - Crashlytics: Firebase Crashlytics + Google Play Android vitals, from catalyst's app monitor:
 *    the crash/ANR rate trend, every open crash card, and the bugs those cards were filed as.
 *  - Automation Testing: bugs filed by the aktrade runner (source 'automation') and its runs.
 *  - Manual Testing: bugs QA logged by hand ('manual') or imported from WhatsApp ('whatsapp').
 * Crashlytics and Automation Testing follow the database's rules for developers (contributor
 * level): crash cards (0056) and automation (0036) are hidden from them.
 */
export type SectionKey = "crashlytics" | "automation" | "manual";

export const SECTIONS: Record<SectionKey, { key: SectionKey; path: string; label: string; blurb: string }> = {
  crashlytics: {
    key: "crashlytics",
    path: "/crashlytics",
    label: "Crashlytics",
    blurb: "Firebase Crashlytics and Google Play Android vitals together: crash and ANR rates, every open crash card, and the bugs they were filed as.",
  },
  automation: {
    key: "automation",
    path: "/automation-testing",
    label: "Automation Testing",
    blurb: "Bugs found by the aktrade test runner, and its latest runs.",
  },
  manual: {
    key: "manual",
    path: "/manual-testing",
    label: "Manual Testing",
    blurb: "Bugs QA logged by hand, and those imported from the client WhatsApp groups.",
  },
};

export const SECTION_ORDER: SectionKey[] = ["crashlytics", "automation", "manual"];

/** The app monitor's sources that are about crashes: Firebase Crashlytics and Play's vitals. */
export const CRASH_SOURCES = ["crashlytics", "vitals"];
/** bugs.source of each bug section */
export const BUG_SOURCES: Record<Exclude<SectionKey, "crashlytics">, string[]> = {
  automation: ["automation"],
  manual: ["manual", "whatsapp"],
};

export function canSeeSection(key: SectionKey, level: RoleLevel): boolean {
  return key === "manual" ? true : canSeeAutomation(level);
}
