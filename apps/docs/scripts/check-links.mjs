// Checks what /open does with a link, against the fixture the desktop and the phone run too.
// Run with `npm run test:links` (Node 22.18+ strips the TypeScript types itself).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildVoltOpenUrl,
  parseVoltLink,
} from "../../../src/vs/platform/voltLinks/common/voltLinks.ts";
import {
  androidAssetLinks,
  appleAppSiteAssociation,
} from "../src/lib/appLinks.ts";
import {
  appHref,
  isInAppBrowser,
  isPhone,
  parseOpenTarget,
  readOpenChoice,
  shareUrl,
  wantsBrowser,
} from "../src/lib/voltOpen.ts";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../src/vs/platform/voltLinks/test/common/voltLinks.fixture.json",
      import.meta.url,
    ),
  ),
);

test("the shared fixture: valid links open as the same target", () => {
  assert.ok(fixture.valid.length > 0);
  for (const { href, link } of fixture.valid) {
    const target = parseOpenTarget(new URL(buildVoltOpenUrl(link)).hash);
    assert.deepEqual(target?.link, link, href);
    assert.deepEqual(parseVoltLink(appHref(target, false)), link, href);
    assert.deepEqual(
      parseOpenTarget(`#${encodeURIComponent(href)}`)?.link,
      link,
      href,
    );
  }
});

test("the shared fixture: refused links open nothing", () => {
  assert.ok(fixture.invalid.length > 0);
  for (const href of fixture.invalid)
    assert.equal(
      parseOpenTarget(`#${encodeURIComponent(href)}`),
      undefined,
      href,
    );
  for (const hash of ["", "#", "#%", "#javascript:alert(1)"])
    assert.equal(parseOpenTarget(hash), undefined, hash);
});

test("the link opens the channel it was copied from, and the phone's one app", () => {
  const target = parseOpenTarget(
    `#${encodeURIComponent("volt-beta://session/a1?env=mac&run=rm")}`,
  );
  assert.equal(appHref(target, false), "volt-beta://session/a1?env=mac");
  assert.equal(appHref(target, true), "volt://session/a1?env=mac");
  assert.equal(
    shareUrl(target),
    `https://getvolt.dev/open#${encodeURIComponent("volt-beta://session/a1?env=mac")}`,
  );
});

test("browsers", () => {
  const safari =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const android =
    "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  assert.deepEqual(
    [isPhone(safari), isPhone(safari, 5), isPhone(android)],
    [false, true, true],
  );
  assert.deepEqual(
    [isInAppBrowser(safari), isInAppBrowser(android)],
    [false, false],
  );
  for (const app of [
    `${android} Telegram-Android/11.4 (Pixel 9)`,
    `${safari} Slack/24.11.0`,
    android.replace("Pixel 9)", "Pixel 9; wv)"),
  ])
    assert.equal(isInAppBrowser(app), true, app);
});

test("the choice on this device, and ?browser", () => {
  const stored = (value) => readOpenChoice({ getItem: () => value });
  assert.deepEqual(
    [stored("app"), stored("browser"), stored("x"), stored(null)],
    ["app", "browser", undefined, undefined],
  );
  assert.deepEqual([wantsBrowser("?browser"), wantsBrowser("")], [true, false]);
});

test("the app link files exist only with a real signer", () => {
  assert.equal(appleAppSiteAssociation(undefined), undefined);
  assert.equal(appleAppSiteAssociation("nope"), undefined);
  assert.deepEqual(
    appleAppSiteAssociation("ABCDE12345").applinks.details[0].appIDs,
    ["ABCDE12345.com.voltadk.volt"],
  );
  assert.equal(androidAssetLinks("ab:cd"), undefined);
  assert.deepEqual(
    androidAssetLinks("ab".repeat(32))[0].target.sha256_cert_fingerprints,
    [Array(32).fill("AB").join(":")],
  );
});
