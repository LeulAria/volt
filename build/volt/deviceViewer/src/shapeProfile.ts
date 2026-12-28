type DevicePlatform = "ios" | "android";

/** A colourway: the metal, the back and the parts that differ from them. */
export interface DeviceFinish {
  readonly frame: number;
  readonly polished: boolean;
  readonly back: number;
  readonly backStyle: "gloss" | "satin" | "metal";
  /** The antenna breaks. */
  readonly band: number;
  /** The camera housing, when it is not the back's colour. */
  readonly plate?: number;
  /** Camera rings and trims, when they are not the frame's metal. */
  readonly accent?: number;
}

export interface DeviceShapeProfile {
  readonly id: "ios-phone" | "ios-tablet" | "android-phone" | "android-tablet";
  /** From the lit display to the body's edge. One unit is about 66 mm on a phone. */
  readonly bezel: number;
  readonly bodyRadius: number;
  readonly screenRadius: number;
  readonly depth: number;
  /** Radius of the frame's rounded edges, front and back. */
  readonly edge: number;
  readonly finish: DeviceFinish;
  readonly buttons: ReadonlyArray<{
    readonly edge: "left" | "right" | "top";
    readonly offset: number;
    readonly length: number;
    /** Level with the frame: a touch-sensitive control. */
    readonly flush?: boolean;
  }>;
  readonly ports: "holes" | "slots";
  readonly earpiece: boolean;
  /** The black camera pill in the display. The simulator's image leaves its place empty. */
  readonly island?: boolean;
  readonly camera: {
    /**
     * `plateau`: a raised island with a ring per lens. `bar`: a metal-ringed pill with every lens
     * under one glass. `lenses`: rings straight on the back.
     */
    readonly style: "plateau" | "bar" | "lenses";
    readonly width: number;
    readonly height: number;
    readonly radius: number;
    /** How far the housing stands out from the back. */
    readonly rise: number;
    readonly insetX: number;
    readonly insetY: number;
    readonly lensRadius: number;
    /** Centres from the housing's centre, seen from behind; a third value overrides the radius. */
    readonly lenses: ReadonlyArray<readonly [x: number, y: number, radius?: number]>;
    readonly flash: readonly [number, number] | null;
    /** A second round window by the flash: a temperature or depth sensor. */
    readonly sensor?: readonly [number, number];
    readonly microphone?: readonly [number, number];
  };
}

/** Colourways by name. The first of a model is its default. */
export const DEVICE_FINISHES = {
  iphoneSage: { frame: 0xb4bfa0, polished: false, back: 0xb3bf9c, backStyle: "gloss", band: 0x98a383 },
  iphoneBlack: { frame: 0x3a3b3e, polished: false, back: 0x1d1e20, backStyle: "gloss", band: 0x2a2b2d },
  iphoneWhite: { frame: 0xdcddde, polished: false, back: 0xeeeeec, backStyle: "gloss", band: 0xc4c5c6 },
  iphoneProSilver: { frame: 0xd3d4d6, polished: false, back: 0xdfe0e0, backStyle: "satin", band: 0xb9babc },
  pixelPorcelain: {
    frame: 0xd9d2c6,
    polished: true,
    back: 0xe9e3d8,
    backStyle: "satin",
    band: 0xcfc7ba,
    plate: 0x08080a,
  },
  pixelObsidian: {
    frame: 0x4a4b4f,
    polished: true,
    back: 0x26272a,
    backStyle: "satin",
    band: 0x38393c,
    plate: 0x060607,
  },
  androidGraphite: {
    frame: 0x8b9199,
    polished: false,
    back: 0x3a434d,
    backStyle: "satin",
    band: 0x6d737a,
  },
  tabletSilver: { frame: 0xc9cbce, polished: false, back: 0xc4c6c9, backStyle: "metal", band: 0xb6b8bb },
  tabletGraphite: { frame: 0x84888d, polished: false, back: 0x7b8086, backStyle: "metal", band: 0x6c7075 },
} as const satisfies Record<string, DeviceFinish>;

/** iPhone 17 and its siblings: flat aluminium sides, two stacked cameras. */
export const IOS_PHONE_SHAPE: DeviceShapeProfile = {
  id: "ios-phone",
  bezel: 0.038,
  bodyRadius: 0.188,
  screenRadius: 0.152,
  depth: 0.083,
  edge: 0.021,
  finish: DEVICE_FINISHES.iphoneSage,
  buttons: [
    { edge: "right", offset: 0.4, length: 0.27 },
    { edge: "right", offset: -0.27, length: 0.29, flush: true },
    { edge: "left", offset: 0.67, length: 0.105 },
    { edge: "left", offset: 0.46, length: 0.18 },
    { edge: "left", offset: 0.235, length: 0.18 },
  ],
  ports: "holes",
  earpiece: true,
  island: true,
  camera: {
    style: "plateau",
    width: 0.31,
    height: 0.59,
    radius: 0.155,
    rise: 0.026,
    insetX: 0.225,
    insetY: 0.365,
    lensRadius: 0.103,
    lenses: [
      [0, 0.14],
      [0, -0.14],
    ],
    flash: [0.245, 0],
    microphone: [0.245, -0.1],
  },
};

/** iPhones without a Dynamic Island: up to the 14 (not Pro), and the e and SE models. */
const IPHONE_PLAIN_SHAPE: DeviceShapeProfile = { ...IOS_PHONE_SHAPE, island: false };

/** iPhone 17 Pro and Pro Max: three cameras on a plateau across the body. */
const IPHONE_PRO_BAR_SHAPE: DeviceShapeProfile = {
  ...IOS_PHONE_SHAPE,
  finish: DEVICE_FINISHES.iphoneProSilver,
  camera: {
    style: "plateau",
    width: 1.01,
    height: 0.62,
    radius: 0.17,
    rise: 0.034,
    insetX: 0.545,
    insetY: 0.36,
    lensRadius: 0.112,
    lenses: [
      [-0.335, 0.145],
      [-0.335, -0.145],
      [-0.085, 0],
    ],
    flash: [0.37, 0.15],
    sensor: [0.37, -0.15],
    microphone: [0.37, 0],
  },
};

/** The Pro phones before: three cameras on a square plateau. */
const IPHONE_PRO_SHAPE: DeviceShapeProfile = {
  ...IOS_PHONE_SHAPE,
  finish: DEVICE_FINISHES.iphoneProSilver,
  camera: {
    style: "plateau",
    width: 0.58,
    height: 0.6,
    radius: 0.17,
    rise: 0.026,
    insetX: 0.345,
    insetY: 0.355,
    lensRadius: 0.112,
    lenses: [
      [-0.14, 0.145],
      [-0.14, -0.145],
      [0.13, 0],
    ],
    flash: [0.18, 0.2],
    sensor: [0.18, -0.2],
  },
};

const IPHONE_PLAIN_PRO_SHAPE: DeviceShapeProfile = { ...IPHONE_PRO_SHAPE, island: false };

export const IOS_TABLET_SHAPE: DeviceShapeProfile = {
  id: "ios-tablet",
  bezel: 0.075,
  bodyRadius: 0.13,
  screenRadius: 0.058,
  depth: 0.02,
  edge: 0.014,
  finish: DEVICE_FINISHES.tabletSilver,
  buttons: [
    { edge: "top", offset: 0.62, length: 0.15 },
    { edge: "right", offset: 0.9, length: 0.11 },
    { edge: "right", offset: 0.76, length: 0.11 },
  ],
  ports: "holes",
  earpiece: false,
  camera: {
    style: "lenses",
    width: 0.19,
    height: 0.19,
    radius: 0.05,
    rise: 0.016,
    insetX: 0.15,
    insetY: 0.15,
    lensRadius: 0.05,
    lenses: [[0, 0]],
    flash: null,
  },
};

/** A current Android slab without a maker's signature: flat sides, cameras straight on the back. */
export const ANDROID_PHONE_SHAPE: DeviceShapeProfile = {
  id: "android-phone",
  bezel: 0.04,
  bodyRadius: 0.142,
  screenRadius: 0.105,
  depth: 0.077,
  edge: 0.02,
  finish: DEVICE_FINISHES.androidGraphite,
  buttons: [
    { edge: "right", offset: 0.22, length: 0.18 },
    { edge: "right", offset: 0.54, length: 0.32 },
  ],
  ports: "slots",
  earpiece: true,
  camera: {
    style: "lenses",
    width: 0.24,
    height: 0.74,
    radius: 0.12,
    rise: 0.026,
    insetX: 0.205,
    insetY: 0.46,
    lensRadius: 0.092,
    lenses: [
      [0, 0.27],
      [0, 0],
      [0, -0.27],
    ],
    flash: [0.2, 0.27],
    sensor: [0.2, 0.135],
  },
};

/** Pixel 9 Pro: a floating pill across the back, its rim polished like the frame. */
const PIXEL_PRO_SHAPE: DeviceShapeProfile = {
  ...ANDROID_PHONE_SHAPE,
  bezel: 0.046,
  bodyRadius: 0.176,
  screenRadius: 0.132,
  depth: 0.086,
  edge: 0.024,
  finish: DEVICE_FINISHES.pixelPorcelain,
  buttons: [
    { edge: "right", offset: 0.56, length: 0.155 },
    { edge: "right", offset: 0.24, length: 0.31 },
  ],
  camera: {
    style: "bar",
    width: 0.93,
    height: 0.285,
    radius: 0.1425,
    rise: 0.052,
    insetX: 0.545,
    insetY: 0.44,
    lensRadius: 0.09,
    lenses: [
      [-0.315, 0],
      [-0.09, 0, 0.098],
      [0.125, 0, 0.078],
    ],
    flash: [0.315, 0.052],
    sensor: [0.315, -0.052],
  },
};

/** The two-camera Pixels. */
const PIXEL_SHAPE: DeviceShapeProfile = {
  ...PIXEL_PRO_SHAPE,
  finish: DEVICE_FINISHES.pixelObsidian,
  camera: {
    ...PIXEL_PRO_SHAPE.camera,
    lenses: [
      [-0.29, 0],
      [-0.04, 0, 0.098],
    ],
    flash: [0.27, 0],
  },
};

const ANDROID_TABLET_SHAPE: DeviceShapeProfile = {
  ...IOS_TABLET_SHAPE,
  id: "android-tablet",
  finish: DEVICE_FINISHES.tabletGraphite,
};

/** Always one of the shapes above, never a copy: callers compare shapes by identity. */
export function resolveDeviceShape(options: {
  platform: DevicePlatform;
  name?: string;
  portraitAspect: number;
}): DeviceShapeProfile {
  // Emulators are often named by their AVD: Pixel_9_Pro.
  const name = (options.name ?? "").replace(/_/g, " ");
  const namedTablet = /\b(ipad|tablet)\b/i.test(name);
  const namedPhone = /\b(iphone|phone)\b/i.test(name);
  const tablet = namedTablet || (!namedPhone && options.portraitAspect >= 0.6);
  if (options.platform === "ios") {
    if (tablet) return IOS_TABLET_SHAPE;
    if (/\b(1[789]|[2-9]\d) Pro\b/i.test(name)) return IPHONE_PRO_BAR_SHAPE;
    if (/\bPro\b/i.test(name)) return /\b1[1-3]\b/.test(name) ? IPHONE_PLAIN_PRO_SHAPE : IPHONE_PRO_SHAPE;
    return /\b(SE|X[RS]?|[6-9]|1[1-4]|1[67]e)\b/i.test(name) ? IPHONE_PLAIN_SHAPE : IOS_PHONE_SHAPE;
  }
  if (tablet) return ANDROID_TABLET_SHAPE;
  if (/\bpixel\b/i.test(name)) return /\bPro\b/i.test(name) ? PIXEL_PRO_SHAPE : PIXEL_SHAPE;
  return ANDROID_PHONE_SHAPE;
}
