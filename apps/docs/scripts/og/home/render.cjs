// Renders the home page's share image: a real Volt window (public/tour/turn.webp, from the landing tour)
// in a tilted tablet, written to scripts/og/home/home.png. generate.mjs copies it to public/og/home.png.
// Run with the Electron of the dev build:  .build/electron/VOLT.app/Contents/MacOS/Electron apps/docs/scripts/og/home
const { app, BrowserWindow, nativeImage } = require("electron");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 630,
    show: false,
    useContentSize: true,
  });
  await win.loadFile(join(__dirname, "page.html"));
  await new Promise((r) => setTimeout(r, 800));
  const dbg = win.webContents.debugger;
  dbg.attach("1.3");
  // drawn at 2x and saved at 1200×630, so edges and text stay crisp
  await dbg.sendCommand("Emulation.setDeviceMetricsOverride", {
    width: 1200,
    height: 630,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await new Promise((r) => setTimeout(r, 400));
  const { data } = await dbg.sendCommand("Page.captureScreenshot", {
    format: "png",
    clip: { x: 0, y: 0, width: 1200, height: 630, scale: 1 },
  });
  const png = nativeImage
    .createFromBuffer(Buffer.from(data, "base64"))
    .resize({ width: 1200, height: 630, quality: "best" })
    .toPNG();
  writeFileSync(join(__dirname, "home.png"), png);
  app.quit();
});
