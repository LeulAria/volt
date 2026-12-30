import {
  CircleGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  Plane,
  Raycaster,
  ShapeGeometry,
  Vector2,
  Vector3,
  type Camera,
  type BufferGeometry,
  type Material,
  type Texture,
} from "three";
import {
  createBottomPorts,
  createButton,
  createFlash,
  createHardwareMaterials,
  createLens,
  frameProfile,
  frameStrip,
  glassPanel,
  loft,
  placeOnEdge,
  roundedShape,
  roundOver,
  type DeviceEdge,
  type HardwareMaterials,
} from "./hardware.ts";
import type { DeviceScreenSize } from "./stream.ts";
import { IOS_PHONE_SHAPE, type DeviceShapeProfile } from "./shapeProfile.ts";
import { addScreenGlass } from "./studio.ts";

const SCREEN_HEIGHT = 2.2;
/** The frame's front edge, the black border's surface on it, and the lit display on that. */
const FRAME_FRONT = 0.0395;
const BORDER_FRONT = 0.0415;
const DISPLAY_FRONT = 0.043;
/** How much metal shows around the glass, front and back. */
const FRAME_LIP = 0.013;

export function phoneDisplayLayout(
  screen: DeviceScreenSize | null,
  rawWidth: number,
  rawHeight: number,
) {
  const width = rawWidth || screen?.width || 900;
  const height = rawHeight || screen?.height || 1950;
  const landscape =
    screen?.orientation === "landscape_left" || screen?.orientation === "landscape_right";
  const rotation =
    screen?.orientation === "landscape_left"
      ? -Math.PI / 2
      : screen?.orientation === "landscape_right"
        ? Math.PI / 2
        : screen?.orientation === "portrait_upside_down"
          ? Math.PI
          : 0;
  return {
    aspect: Math.min(width, height) / Math.max(width, height),
    rotation,
    landscape,
    rawLandscape: width > height,
  };
}

/** The cameras on the back, facing +z with the back's surface at zero. */
function createRearCamera(camera: DeviceShapeProfile["camera"], materials: HardwareMaterials) {
  const group = new Group();
  group.name = "rear-camera";
  const { width, height, radius, rise } = camera;
  const add = (geometry: BufferGeometry, material: Material, z = 0) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.z = z;
    group.add(mesh);
    return mesh;
  };
  // Where lenses and small windows stand inside the housing's outline.
  let floor = 0;
  if (camera.style === "plateau") {
    // Flares out of the back in one piece, as the glass is milled.
    add(
      loft(
        width,
        height,
        radius,
        [
          [-0.012, -0.001],
          [-0.005, 0.001],
          [-0.001, 0.005],
          [0, 0.009],
          ...roundOver(0, rise - 0.009, 0.01, 0.009, 7),
          [0.012, rise],
          [0.03, rise],
        ],
        true,
        24,
      ),
      materials.plateau,
    ).name = "camera-plate";
    floor = rise;
  } else if (camera.style === "bar") {
    add(
      loft(
        width,
        height,
        radius,
        [
          [0, -0.002],
          ...roundOver(0, rise - 0.01, 0.012, 0.01, 8),
          [0.015, rise],
          [0.0165, rise - 0.0015],
          [0.0165, rise - 0.026],
        ],
        false,
        28,
      ),
      materials.polish,
    ).name = "camera-plate";
    floor = rise - 0.025;
    const inner = [width - 0.033, height - 0.033, radius - 0.0165] as const;
    add(loft(...inner, [[0, floor - 0.001], [0, floor]], true, 28), materials.plate);
    // One pane over every camera.
    const pane = loft(...inner, [[0, rise - 0.0035], [0.004, rise - 0.0025], [0.012, rise - 0.0025]], true, 28);
    add(pane, materials.cover).renderOrder = 1;
  }
  const shared = camera.style === "bar";
  for (const [x, y, lensRadius] of camera.lenses) {
    const lens = createLens(
      lensRadius ?? camera.lensRadius,
      shared ? 0.021 : camera.style === "lenses" ? rise : 0.024,
      !shared,
      materials,
    );
    lens.position.set(x, y, floor);
    group.add(lens);
  }
  const surfaceAt = (x: number, y: number) =>
    camera.style !== "lenses" && Math.abs(x) < width / 2 && Math.abs(y) < height / 2
      ? floor + 0.0012
      : 0.0012;
  const place = (object: Group | Mesh, [x, y]: readonly [number, number]) => {
    object.position.set(x, y, surfaceAt(x, y));
    group.add(object);
  };
  if (camera.flash) place(createFlash(shared ? 0.026 : 0.034, materials), camera.flash);
  if (camera.sensor) {
    const sensor = new Group();
    const window = new Mesh(new CircleGeometry(0.027, 32), materials.bezel);
    const element = new Mesh(new CircleGeometry(0.013, 24), materials.coating);
    element.position.z = 0.0006;
    sensor.add(window, element);
    place(sensor, camera.sensor);
  }
  if (camera.microphone)
    place(new Mesh(new CircleGeometry(0.0085, 16), materials.hole), camera.microphone);
  return group;
}

export function createPhoneScene(
  texture: Texture,
  layout: ReturnType<typeof phoneDisplayLayout>,
  profile: DeviceShapeProfile = IOS_PHONE_SHAPE,
) {
  const { aspect } = layout;
  const root = new Group();
  const orientation = new Group();
  root.add(orientation);
  const screenWidth = SCREEN_HEIGHT * aspect;
  const width = screenWidth + profile.bezel * 2;
  const height = SCREEN_HEIGHT + profile.bezel * 2;
  const backZ = 0.01 - profile.depth;
  const middle = (FRAME_FRONT + backZ) / 2;
  const materials = createHardwareMaterials(profile.finish);

  const section = frameProfile(backZ, FRAME_FRONT, profile.edge);
  const body = new Mesh(loft(width, height, profile.bodyRadius, section, false, 24), materials.metal);
  body.name = "device-frame";
  orientation.add(body);
  const paneWidth = width - FRAME_LIP * 2;
  const paneHeight = height - FRAME_LIP * 2;
  const paneRadius = profile.bodyRadius - FRAME_LIP;
  const face = new Mesh(
    glassPanel(paneWidth, paneHeight, paneRadius, BORDER_FRONT),
    materials.bezel,
  );
  orientation.add(face);
  const back = new Mesh(glassPanel(paneWidth, paneHeight, paneRadius, 0.002), materials.back);
  back.name = "device-back";
  back.rotation.y = Math.PI;
  back.position.z = backZ;
  orientation.add(back);

  const screenGeometry = new ShapeGeometry(
    roundedShape(screenWidth, SCREEN_HEIGHT, profile.screenRadius, 24),
  );
  updateDisplayUv(screenGeometry, screenWidth, SCREEN_HEIGHT, layout);
  const screenMaterial = new MeshBasicMaterial({ map: texture, toneMapped: false });
  const display = new Mesh(screenGeometry, screenMaterial);
  display.position.z = DISPLAY_FRONT;
  orientation.add(display);
  const glass = addScreenGlass(display, 0.0012);

  if (profile.island) {
    const island = new Group();
    const pill = new Mesh(new ShapeGeometry(roundedShape(0.317, 0.095, 0.0475, 20)), materials.island);
    const camera = new Mesh(new CircleGeometry(0.0165, 32), materials.barrel);
    const pupil = new Mesh(new CircleGeometry(0.0105, 24), materials.coating);
    camera.position.set(0.107, 0, 0.0002);
    pupil.position.set(0.107, 0, 0.0004);
    island.add(pill, camera, pupil);
    // Over the lit image and under the cover glass, which reflects across both.
    island.position.set(0, SCREEN_HEIGHT / 2 - 0.0775, DISPLAY_FRONT + 0.0004);
    orientation.add(island);
  }

  if (profile.earpiece) {
    const slit = new Mesh(
      loft(0.19, 0.0075, 0.0075, [[0, 0], [0, 0.0005]], true, 6),
      materials.barrel,
    );
    slit.position.set(
      0,
      SCREEN_HEIGHT / 2 + (profile.bezel - FRAME_LIP) / 2,
      BORDER_FRONT + 0.0002,
    );
    orientation.add(slit);
  }

  const bodyDepth = FRAME_FRONT - backZ;
  for (const { edge, offset, length, flush } of profile.buttons) {
    const button = createButton(
      length,
      Math.min(0.043, bodyDepth * 0.42),
      flush ?? false,
      materials,
    );
    placeOnEdge(button, edge, offset, width, height, middle);
    orientation.add(button);
  }
  const strip = (edge: DeviceEdge, offset: number) => {
    const band = new Mesh(frameStrip(section, 0.0135, middle), materials.band);
    placeOnEdge(band, edge, offset, width, height, middle);
    orientation.add(band);
  };
  const corner = profile.bodyRadius * 1.28 + 0.02;
  for (const side of [-1, 1]) {
    strip("left", side * (height / 2 - corner));
    strip("right", side * (height / 2 - corner));
    if (profile.id === "android-phone") strip("top", side * (width / 2 - corner));
  }
  if (bodyDepth > 0.07) {
    const ports = createBottomPorts(profile.ports, materials);
    placeOnEdge(ports, "bottom", 0, width, height, middle);
    orientation.add(ports);
  }

  const rearCamera = createRearCamera(profile.camera, materials);
  // The back's glass stands just over the frame.
  rearCamera.position.set(
    width / 2 - profile.camera.insetX,
    height / 2 - profile.camera.insetY,
    backZ - 0.002,
  );
  rearCamera.rotation.y = Math.PI;
  orientation.add(rearCamera);

  let activeLayout = layout;
  const screenPoint = createDisplayProjection(
    display,
    orientation,
    screenWidth,
    SCREEN_HEIGHT,
    () => activeLayout,
  );
  return {
    root,
    orientation,
    width,
    height,
    screenPoint,
    setDisplay(nextTexture: Texture, nextLayout: PhoneDisplayLayout) {
      activeLayout = nextLayout;
      screenMaterial.map = nextTexture;
      updateDisplayUv(screenGeometry, screenWidth, SCREEN_HEIGHT, activeLayout);
    },
    dispose() {
      glass.dispose();
      root.traverse((object) => {
        if (object instanceof Mesh) object.geometry.dispose();
      });
      materials.dispose();
      screenMaterial.dispose();
    },
  };
}

export type PhoneDisplayLayout = ReturnType<typeof phoneDisplayLayout>;

export function updateDisplayUv(
  geometry: BufferGeometry,
  width: number,
  height: number,
  layout: PhoneDisplayLayout,
) {
  const position = geometry.getAttribute("position");
  if (!geometry.hasAttribute("uv")) {
    geometry.setAttribute(
      "uv",
      new Float32BufferAttribute(new Float32Array(position.count * 2), 2),
    );
  }
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < position.count; i++) {
    const u = (position.getX(i) + width / 2) / width;
    const v = (position.getY(i) + height / 2) / height;
    uv.setXY(
      i,
      layout.rawLandscape ? (layout.rotation > 0 ? 1 - v : v) : u,
      layout.rawLandscape ? (layout.rotation > 0 ? u : 1 - u) : v,
    );
  }
  uv.needsUpdate = true;
}

export function createDisplayProjection(
  display: Mesh,
  orientation: Group,
  width: number,
  height: number,
  getLayout: () => PhoneDisplayLayout,
) {
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const local = new Vector3();
  display.geometry.computeBoundingBox();
  const z = display.position.z + (display.geometry.boundingBox?.max.z ?? 0);
  const plane = new Plane(new Vector3(0, 0, 1), -z);
  return (x: number, y: number, camera: Camera, captured = false) => {
    orientation.updateWorldMatrix(true, true);
    camera.updateMatrixWorld(true);
    pointer.set(x * 2 - 1, 1 - y * 2);
    raycaster.setFromCamera(pointer, camera);
    if (!captured) {
      const hit = raycaster.intersectObject(display, false)[0];
      if (!hit) return null;
      local.copy(hit.point);
      orientation.worldToLocal(local);
    } else {
      const ray = raycaster.ray.clone().applyMatrix4(orientation.matrixWorld.clone().invert());
      if (!ray.intersectPlane(plane, local)) return null;
    }
    const u = Math.min(1, Math.max(0, (local.x + width / 2) / width));
    const v = Math.min(1, Math.max(0, (local.y + height / 2) / height));
    const { rotation } = getLayout();
    if (rotation === -Math.PI / 2) return { x: v, y: u };
    if (rotation === Math.PI / 2) return { x: 1 - v, y: 1 - u };
    if (rotation === Math.PI) return { x: 1 - u, y: v };
    return { x: u, y: 1 - v };
  };
}
