import {
  BufferGeometry,
  CircleGeometry,
  DataTexture,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  Shape,
  Vector2,
  Vector3,
  type Material,
  type Object3D,
} from "three";
import type { DeviceFinish } from "./shapeProfile.ts";
import { createReflectionMaterial } from "./studio.ts";

export type DeviceEdge = "left" | "right" | "top" | "bottom";

/** One step of a cross-section: how far in from the outline, at which height. */
export type ProfileStep = readonly [inset: number, z: number];

/**
 * A rounded rectangle whose corners ease into the straight edges (a superellipse), as phone bodies
 * do, instead of a circular arc that starts abruptly. Counterclockwise. A radius of half the short
 * side gives true semicircles, so pills and circles use it too.
 */
export function roundedOutline(width: number, height: number, radius: number, segments = 16) {
  const limit = Math.min(width, height) / 2;
  const r = Math.max(0.0001, Math.min(radius, limit));
  const extent = Math.min(r * 1.28, limit);
  // The exponent that keeps the corner's diagonal where a circular arc of `r` has it.
  const power = -2 * Math.log2(1 - (0.2929 * r) / extent);
  const points: Vector2[] = [];
  for (const [quarter, sx, sy] of [
    [0, 1, -1],
    [1, 1, 1],
    [2, -1, 1],
    [3, -1, -1],
  ] as const) {
    for (let i = 0; i <= segments; i++) {
      const angle = ((quarter - 1 + i / segments) * Math.PI) / 2;
      const x = Math.pow(Math.abs(Math.cos(angle)), power);
      const y = Math.pow(Math.abs(Math.sin(angle)), power);
      points.push(
        new Vector2(
          sx * (width / 2 - extent + extent * x),
          sy * (height / 2 - extent + extent * y),
        ),
      );
    }
  }
  return points;
}

export function roundedShape(width: number, height: number, radius: number, segments?: number) {
  return new Shape(roundedOutline(width, height, radius, segments));
}

/**
 * Sweeps a cross-section around a rounded outline: rings from the lowest step to the highest,
 * smooth-shaded, optionally closed with a flat cap. U runs along the outline, V across it.
 */
export function loft(
  width: number,
  height: number,
  radius: number,
  profile: readonly ProfileStep[],
  cap: boolean,
  segments = 16,
) {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  let columns = 0;
  let across = 0;
  profile.forEach(([inset, z], ring) => {
    const outline = roundedOutline(
      width - inset * 2,
      height - inset * 2,
      radius - inset,
      segments,
    );
    outline.push(outline[0]!.clone());
    columns = outline.length;
    const before = profile[ring - 1];
    if (before) across += Math.hypot(inset - before[0], z - before[1]);
    let along = 0;
    outline.forEach((point, i) => {
      if (i) along += point.distanceTo(outline[i - 1]!);
      positions.push(point.x, point.y, z);
      uvs.push(along, across);
    });
  });
  for (let ring = 0; ring < profile.length - 1; ring++) {
    for (let i = 0; i < columns - 1; i++) {
      const a = ring * columns + i;
      const b = a + columns;
      index.push(a, a + 1, b + 1, a, b + 1, b);
    }
  }
  if (cap) {
    const last = (profile.length - 1) * columns;
    const center = positions.length / 3;
    positions.push(0, 0, profile[profile.length - 1]![1]);
    uvs.push(0, across + Math.min(width, height) / 2);
    for (let i = 0; i < columns - 1; i++) index.push(last + i, last + i + 1, center);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // The outline's first and last columns are one edge: share their normal so no seam shows.
  const normals = geometry.getAttribute("normal");
  const first = new Vector3();
  const second = new Vector3();
  for (let ring = 0; ring < profile.length; ring++) {
    const a = ring * columns;
    const b = a + columns - 1;
    first.fromBufferAttribute(normals, a).add(second.fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, first.x, first.y, first.z);
    normals.setXYZ(b, first.x, first.y, first.z);
  }
  return geometry;
}

/** A quarter-round from (`inset`, `low`) up to (`inset + size`, `low + rise`), as profile steps. */
export function roundOver(inset: number, low: number, size: number, rise: number, steps = 6) {
  return Array.from({ length: steps + 1 }, (_, i): ProfileStep => {
    const angle = (i / steps) * (Math.PI / 2);
    return [inset + size * (1 - Math.cos(angle)), low + rise * Math.sin(angle)];
  });
}

/** The frame's cross-section, back to front: rounded edges around a flat band. */
export function frameProfile(back: number, front: number, edge: number): ProfileStep[] {
  const front6 = roundOver(0, front - edge, edge, edge);
  const back6 = front6.map(([inset, z]): ProfileStep => [inset, back + front - z]).reverse();
  return [...back6, ...front6];
}

/** Glass over a frame: a short curve up from under the frame's lip, then flat. */
export function glassPanel(width: number, height: number, radius: number, top: number) {
  return loft(
    width,
    height,
    radius,
    [...roundOver(0, top - 0.005, 0.007, 0.005, 5), [0.009, top], [0.02, top]],
    true,
  );
}

/** Stands `object` (modelled facing +z, its length along x) on an edge of a body. */
export function placeOnEdge(
  object: Object3D,
  edge: DeviceEdge,
  offset: number,
  width: number,
  height: number,
  z: number,
) {
  const depth = new Vector3(0, 0, 1);
  const [along, outward, at] = {
    right: [new Vector3(0, 1, 0), new Vector3(1, 0, 0), new Vector3(width / 2, offset, z)],
    left: [new Vector3(0, -1, 0), new Vector3(-1, 0, 0), new Vector3(-width / 2, offset, z)],
    top: [new Vector3(-1, 0, 0), new Vector3(0, 1, 0), new Vector3(offset, height / 2, z)],
    bottom: [new Vector3(1, 0, 0), new Vector3(0, -1, 0), new Vector3(offset, -height / 2, z)],
  }[edge] as [Vector3, Vector3, Vector3];
  object.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(along, depth, outward));
  object.position.copy(at);
}

/** A strip across the frame that follows its cross-section: the antenna breaks. */
export function frameStrip(profile: readonly ProfileStep[], width: number, middle: number) {
  const positions: number[] = [];
  const index: number[] = [];
  profile.forEach(([inset, z], i) => {
    // Just proud of the metal, all the way round the edge.
    const y = (z - middle) * 1.012;
    positions.push(-width / 2, y, 0.0006 - inset, width / 2, y, 0.0006 - inset);
    if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2 + 1, i * 2 - 2, i * 2 + 1, i * 2);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** A key: a capsule with softened edges in a dark seat, or a flush sensor strip. */
export function createButton(
  length: number,
  thickness: number,
  flush: boolean,
  materials: HardwareMaterials,
) {
  const group = new Group();
  const seat = new Mesh(
    loft(length + 0.009, thickness + 0.009, thickness, [[0, -0.004], [0, 0.0008]], true, 8),
    materials.dark,
  );
  const rise = flush ? 0.0022 : 0.0105;
  const cap = new Mesh(
    loft(
      length,
      thickness,
      thickness,
      [[0, -0.004], ...roundOver(0, rise - 0.004, 0.005, 0.004, 4), [0.007, rise]],
      true,
      8,
    ),
    flush ? materials.sensor : materials.metal,
  );
  group.add(seat, cap);
  return group;
}

/** The connector and the speaker and microphone openings along the bottom edge. */
export function createBottomPorts(style: "holes" | "slots", materials: HardwareMaterials) {
  const group = new Group();
  const pill = (width: number, height: number, z: number, material: Material, x = 0) => {
    const mesh = new Mesh(loft(width, height, height, [[0, z - 0.001], [0, z]], true, 8), material);
    mesh.position.x = x;
    group.add(mesh);
  };
  pill(0.146, 0.057, 0.0008, materials.polish);
  pill(0.135, 0.046, 0.0013, materials.hole);
  pill(0.098, 0.011, 0.0018, materials.barrel);
  if (style === "slots") {
    pill(0.15, 0.019, 0.0012, materials.hole, -0.235);
    pill(0.15, 0.019, 0.0012, materials.hole, 0.235);
    return group;
  }
  const hole = (x: number, radius: number, material: Material) => {
    const mesh = new Mesh(new CircleGeometry(radius, 20), material);
    mesh.position.set(x, 0, 0.0012);
    group.add(mesh);
  };
  for (const side of [-1, 1]) {
    // The screw beside the connector, then the drilled row.
    hole(side * 0.112, 0.0105, materials.barrel);
    for (let i = 0; i < 5; i++) hole(side * (0.168 + i * 0.034), 0.0115, materials.hole);
  }
  return group;
}

/**
 * A camera: a turned metal ring (unless it sits under a shared glass), a stepped black barrel that
 * goes down to the coated front element, and clear glass over it. Built facing +z; `height` is how
 * far it stands above its base.
 */
export function createLens(
  radius: number,
  height: number,
  ring: boolean,
  materials: HardwareMaterials,
) {
  const group = new Group();
  group.name = "camera-lens";
  const lathe = (points: ReadonlyArray<readonly [number, number]>, material: Material) => {
    const mesh = new Mesh(
      new LatheGeometry(
        points.map(([r, y]) => new Vector2(r, y)),
        56,
      ),
      material,
    );
    // Lathes turn around y; cameras look along z.
    mesh.rotation.x = Math.PI / 2;
    group.add(mesh);
    return mesh;
  };
  const rim = radius * 0.13;
  if (ring) {
    lathe(
      [
        [radius + rim, -0.004],
        [radius + rim, height - 0.006],
        [radius + rim * 0.92, height - 0.0025],
        [radius + rim * 0.7, height - 0.0003],
        [radius + rim * 0.45, height],
        [radius + rim * 0.1, height - 0.0008],
        [radius, height - 0.004],
      ],
      materials.polish,
    );
  }
  const top = height - 0.0035;
  if (!ring) {
    // Under a shared glass the barrel's own black collar shows instead.
    lathe(
      [
        [radius * 1.05, 0],
        [radius * 1.05, top - 0.001],
        [radius * 1.03, top],
        [radius, top],
      ],
      materials.barrel,
    );
  }
  const deep = Math.min(0.03, height * 0.8);
  const steps: Array<readonly [number, number]> = [
    [radius, top],
    [radius * 0.8, top - deep * 0.06],
    [radius * 0.785, top - deep * 0.3],
    [radius * 0.66, top - deep * 0.34],
    [radius * 0.645, top - deep * 0.62],
    [radius * 0.53, top - deep * 0.68],
    [radius * 0.515, top - deep * 0.9],
    [radius * 0.45, top - deep],
  ];
  lathe(steps, materials.barrel);
  // A hairline of bright metal on the barrel's first step.
  lathe(
    [
      [radius * 0.805, top - deep * 0.05],
      [radius * 0.785, top - deep * 0.03],
      [radius * 0.77, top - deep * 0.06],
    ],
    materials.trim,
  );
  const element = (outer: number, inner: number, base: number, dome: number, material: Material) =>
    lathe(
      Array.from({ length: 9 }, (_, i) => {
        const r = outer + ((inner - outer) * i) / 8;
        return [r, base + dome * (1 - (r / outer) ** 2)] as const;
      }),
      material,
    );
  element(radius * 0.46, radius * 0.2, top - deep, deep * 0.5, materials.coating);
  element(radius * 0.24, 0.0001, top - deep * 0.68, deep * 0.16, materials.pupil);
  if (ring) {
    const cover = new Mesh(new CircleGeometry(radius, 56), materials.cover);
    cover.position.z = height - 0.003;
    cover.renderOrder = 1;
    group.add(cover);
  }
  return group;
}

/** The two-tone LED behind its diffuser. */
export function createFlash(radius: number, materials: HardwareMaterials) {
  const group = new Group();
  const base = new Mesh(new CircleGeometry(radius * 1.16, 32), materials.barrel);
  const led = new Mesh(new CircleGeometry(radius, 32), materials.flash);
  led.position.z = 0.0006;
  const core = new Mesh(new CircleGeometry(radius * 0.5, 24), materials.flashCore);
  core.position.z = 0.0012;
  group.add(base, led, core);
  return group;
}

export type HardwareMaterials = ReturnType<typeof createHardwareMaterials>;

/** Multicoated camera glass: a faint cool reflection, never a white sheet over the lenses. */
function createCameraGlass() {
  const glass = createReflectionMaterial(0.03);
  glass.specularIntensity = 0.13;
  glass.specularColor.set(0xb9c6f5);
  return glass;
}

/** Fine lengthwise grain for the metal's roughness: rows of slightly different gloss. */
function createGrain() {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  // Deterministic, so a phone looks the same each time it is built.
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < size; y++) {
    const row = 0.78 + random() * 0.17;
    for (let x = 0; x < size; x++) {
      const value = Math.round(255 * Math.min(1, row + random() * 0.05));
      data.set([value, value, value, 255], (y * size + x) * 4);
    }
  }
  const grain = new DataTexture(data, size, size);
  grain.wrapS = grain.wrapT = RepeatWrapping;
  grain.repeat.set(2, 9);
  grain.magFilter = LinearFilter;
  grain.minFilter = LinearMipmapLinearFilter;
  grain.generateMipmaps = true;
  grain.anisotropy = 4;
  grain.needsUpdate = true;
  return grain;
}

export function createHardwareMaterials(finish: DeviceFinish) {
  const grain = createGrain();
  const backs = {
    // Colour deep in polished glass.
    gloss: { metalness: 0, roughness: 0.55, clearcoat: 1, clearcoatRoughness: 0.07 },
    // Etched glass: a wide soft sheen.
    satin: { metalness: 0.08, roughness: 0.4, clearcoat: 0.35, clearcoatRoughness: 0.38 },
    // Bead-blasted aluminium.
    metal: { metalness: 1, roughness: 0.48, clearcoat: 0, clearcoatRoughness: 0 },
  } as const;
  const metal = new MeshPhysicalMaterial({
    color: finish.frame,
    metalness: 1,
    roughness: finish.polished ? 0.2 : 0.38,
    roughnessMap: grain,
    anisotropy: finish.polished ? 0.15 : 0.45,
  });
  const polish = new MeshStandardMaterial({
    color: finish.accent ?? finish.frame,
    metalness: 1,
    roughness: 0.16,
  });
  const materials = {
    metal,
    polish,
    back: new MeshPhysicalMaterial({ color: finish.back, ...backs[finish.backStyle] }),
    /** A raised camera island, in the back's own colour. */
    plateau: new MeshPhysicalMaterial({ color: finish.back, ...backs[finish.backStyle === "gloss" ? "satin" : "gloss"] }),
    /** The black floor under a camera bar's glass. */
    plate: new MeshPhysicalMaterial({ color: finish.plate ?? 0x08080a, ...backs.satin }),
    /** The black border around a display. */
    bezel: new MeshPhysicalMaterial({
      color: 0x020203,
      metalness: 0,
      roughness: 0.35,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
    }),
    /** The pill in the display: unlit black, like a part of the screen that is off. */
    island: new MeshBasicMaterial({ color: 0x000000, toneMapped: false }),
    band: new MeshStandardMaterial({ color: finish.band, metalness: 0.1, roughness: 0.5 }),
    sensor: new MeshPhysicalMaterial({
      color: finish.frame,
      metalness: 0.85,
      roughness: 0.2,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
    }),
    dark: new MeshStandardMaterial({ color: 0x050506, metalness: 0.2, roughness: 0.7 }),
    hole: new MeshStandardMaterial({ color: 0x010101, metalness: 0, roughness: 1 }),
    barrel: new MeshStandardMaterial({ color: 0x0b0b0d, metalness: 0.5, roughness: 0.42 }),
    trim: new MeshStandardMaterial({ color: 0x5a5c62, metalness: 1, roughness: 0.25 }),
    /** Anti-reflective coating: what it does reflect comes back blue to violet. */
    coating: new MeshPhysicalMaterial({
      color: 0x1c2040,
      metalness: 1,
      roughness: 0.09,
      iridescence: 0.35,
      iridescenceIOR: 1.7,
      iridescenceThicknessRange: [220, 220],
    }),
    pupil: new MeshPhysicalMaterial({
      color: 0x04050a,
      metalness: 0.2,
      roughness: 0.04,
      clearcoat: 1,
    }),
    cover: createCameraGlass(),
    flash: new MeshPhysicalMaterial({ color: 0xf3ecdc, roughness: 0.35, clearcoat: 1 }),
    flashCore: new MeshPhysicalMaterial({ color: 0xe8c66a, roughness: 0.4, clearcoat: 1 }),
  };
  return {
    ...materials,
    dispose() {
      grain.dispose();
      for (const material of Object.values(materials)) material.dispose();
    },
  };
}
