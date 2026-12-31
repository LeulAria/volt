// The desktop's own link parser: it imports nothing, so the site runs the same file, not a copy.
import {
  buildVoltLink,
  buildVoltOpenUrl,
  parseVoltOpenUrl,
  VOLT_LINK_SCHEMES,
  type VoltLink,
  type VoltLinkScheme,
} from "../../../../src/vs/platform/voltLinks/common/voltLinks.ts";

/** What /open was asked to open. Read from after the `#`, which browsers never send to a server. */
export interface OpenTarget {
  link: VoltLink;
  /** The release channel the link was copied from. */
  scheme: VoltLinkScheme;
}

export type OpenChoice = "app" | "browser";

/** Where the choice between the app and the browser is kept, on this device only. */
export const OPEN_CHOICE_KEY = "volt.open.choice";

/** The target in a page's `#…`, or undefined when it is not a link Volt opens. */
export function parseOpenTarget(hash: string): OpenTarget | undefined {
  const link = hash.length > 1 ? parseVoltOpenUrl(hash) : undefined;
  if (!link) return undefined;
  const written = decodeURIComponent(hash.slice(1))
    .trim()
    .split("://")[0]
    .toLowerCase();
  return {
    link,
    scheme: VOLT_LINK_SCHEMES.find((scheme) => scheme === written) ?? "volt",
  };
}

const PHONE = /android|iphone|ipad|ipod/i;

/** iPadOS says it is a Mac; only its touch points tell. */
export function isPhone(userAgent: string, touchPoints = 0): boolean {
  return (
    PHONE.test(userAgent) || (/macintosh/i.test(userAgent) && touchPoints > 1)
  );
}

/** The link that opens the app, written anew from the parsed target. The phone has one app for every channel. */
export function appHref(target: OpenTarget, phone: boolean): string {
  return buildVoltLink(target.link, phone ? "volt" : target.scheme);
}

/** The address of this page for the same target, to copy out of an in-app browser. */
export function shareUrl(target: OpenTarget): string {
  return buildVoltOpenUrl(target.link, target.scheme);
}

/** `?browser` (Volt's "Open It There"): the target is on another computer, so its app isn't tried. */
export function wantsBrowser(search: string): boolean {
  return new URLSearchParams(search).has("browser");
}

/**
 * Browsers inside other apps (Slack, Telegram, …), which don't hand links to other apps. The ones that
 * look exactly like Safari or Chrome can't be told apart: they get the normal page.
 */
export function isInAppBrowser(userAgent: string): boolean {
  return /\bSlack|Telegram|FBAN|FBAV|Instagram|\bLine\/|MicroMessenger|LinkedInApp|Twitter|Discord|; wv\)/i.test(
    userAgent,
  );
}

export function readOpenChoice(
  storage: Pick<Storage, "getItem">,
): OpenChoice | undefined {
  const saved = storage.getItem(OPEN_CHOICE_KEY);
  return saved === "app" || saved === "browser" ? saved : undefined;
}

/** What is opening, in words: `src/app.ts, line 12`. */
export function describeTarget({ link }: OpenTarget): string {
  switch (link.kind) {
    case "session":
      return "A chat";
    case "file":
      return link.line ? `${link.path}, line ${link.line}` : link.path;
    case "artifact":
      return "An artifact";
    case "ticket":
      return `Ticket ${link.key}`;
    case "pr":
      return `${link.owner}/${link.repo} #${link.number}`;
    case "project":
      return "A project";
    case "note":
      return "A note";
    case "automation":
      return "An automation";
    case "memory":
      return `Memory ${link.name}`;
    case "skill":
      return `Skill ${link.name}`;
    case "inbox":
      return "Your inbox";
  }
}
