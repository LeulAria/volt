import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  type Box3,
  type BufferGeometry,
  type Object3D,
  type WebGLRenderer,
} from "three";

/** One light panel: where it hangs (it always faces the device), its size, colour and radiance. */
type Softbox = readonly [
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  color: number,
  radiance: number,
];

/**
 * The device sits at the origin and the camera looks at it from +z, so a face turned to the viewer
 * reflects what hangs behind the camera. That direction stays dim: a screen seen straight on keeps
 * its contrast, and the panels slide over the glass as the device turns.
 */
const SOFTBOXES: readonly Softbox[] = [
  // Key: large, upper left, in front.
  [-5.5, 5.5, 4.5, 5, 4, 0xfff6ea, 9],
  // Strips: the long highlights down the left and right edges.
  [-7.5, 0, 0.6, 1.3, 9, 0xf2f6ff, 9],
  [7.5, 0.5, 1.2, 1.1, 9, 0xffffff, 11],
  // Set back beside the device: a bright run down the flat sides of a turned one, fading to its foot.
  [-7.2, 2.6, -2.6, 1.5, 6, 0xffffff, 5],
  [7.2, 2.2, -2.9, 1.5, 6, 0xf6f8ff, 5],
  // Soft bands that slide over the glass, front or back, as it turns.
  [-7.2, 1.2, 3.1, 0.9, 7, 0xf4f7ff, 1.3],
  [7.2, 1.2, 2.9, 0.9, 7, 0xffffff, 1.1],
  // Fill: weak and cool, lower right.
  [5, -3, 5.5, 4, 3, 0xcfdcff, 1.6],
  // Overhead and back panels: the top edge, and the rim of a turned device.
  [0, 8, -1, 7, 2.4, 0xffffff, 6],
  [3.5, 2.5, -7, 4, 6, 0xe8efff, 1.4],
  [-4, 1, -7, 2, 7, 0xffeedd, 1.2],
];

/** A photo studio in light panels, baked once into a reflection map. Nothing is fetched. */
function createStudioEnvironment(renderer: WebGLRenderer) {
  const studio = new Scene();
  const geometries: BufferGeometry[] = [];
  const materials: MeshBasicMaterial[] = [];

  // The room: a dim warm floor rising to a cooler, brighter ceiling.
  const room = new SphereGeometry(20, 32, 24);
  const positions = room.getAttribute("position");
  const colors = new Float32Array(positions.count * 3);
  const floor = new Color(0.07, 0.065, 0.06);
  const wall = new Color(0.2, 0.203, 0.212);
  const ceiling = new Color(0.36, 0.38, 0.41);
  const mixed = new Color();
  for (let i = 0; i < positions.count; i++) {
    const height = positions.getY(i) / 20;
    if (height < 0) mixed.copy(wall).lerp(floor, Math.min(1, -height * 1.8));
    else mixed.copy(wall).lerp(ceiling, height);
    mixed.toArray(colors, i * 3);
  }
  room.setAttribute("color", new Float32BufferAttribute(colors, 3));
  const roomMaterial = new MeshBasicMaterial({ vertexColors: true, side: BackSide });
  geometries.push(room);
  materials.push(roomMaterial);
  studio.add(new Mesh(room, roomMaterial));

  for (const [x, y, z, width, height, color, radiance] of SOFTBOXES) {
    const geometry = new PlaneGeometry(width, height);
    const material = new MeshBasicMaterial({ side: DoubleSide });
    material.color.set(color).multiplyScalar(radiance);
    const panel = new Mesh(geometry, material);
    panel.position.set(x, y, z);
    panel.lookAt(0, 0, 0);
    geometries.push(geometry);
    materials.push(material);
    studio.add(panel);
  }

  const generator = new PMREMGenerator(renderer);
  try {
    // A little blur gives the panels soft edges, as diffusion cloth does.
    return generator.fromScene(studio, 0.012);
  } finally {
    generator.dispose();
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
  }
}

export interface Studio {
  /** Fits the soft shadow behind the device as it is posed now. */
  readonly updateShadow: (device: Object3D) => void;
  readonly dispose: () => void;
}

/**
 * Lights `scene` for product shots: reflections from the softboxes, two small lights for crisp
 * glints, filmic tone mapping, and a soft shadow behind the device. Live screens opt out with
 * `toneMapped: false`, so their colours stay exact.
 */
export function createStudio(renderer: WebGLRenderer, scene: Scene): Studio {
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.8;
  const environment = createStudioEnvironment(renderer);
  scene.environment = environment.texture;
  const key = new DirectionalLight(0xfff4e6, 0.9);
  key.position.set(-3, 4, 5);
  const rim = new DirectionalLight(0xe6eeff, 0.7);
  rim.position.set(4, 1.5, -3);
  const shadow = createDropShadow();
  scene.add(key, rim, shadow.mesh);
  return {
    updateShadow: shadow.update,
    dispose() {
      scene.remove(key, rim, shadow.mesh);
      scene.environment = null;
      shadow.dispose();
      environment.dispose();
    },
  };
}

/**
 * A blurred rounded box on a plane behind the device. It lives in the scene, not under the
 * device's root, so it takes part in neither the framing bounds nor any raycast.
 */
function createDropShadow() {
  const half = { value: new Vector2(1, 1) };
  const plane = { value: new Vector2(1, 1) };
  const blur = { value: 0.2 };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: { half2: half, plane2: plane, blur },
    vertexShader: `
      varying vec2 at;
      uniform vec2 plane2;
      void main() {
        at = position.xy * plane2;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 at;
      uniform vec2 half2;
      uniform float blur;
      float falloff(vec2 p, float spread) {
        float radius = min(spread, min(half2.x, half2.y));
        vec2 q = abs(p) - half2 + radius;
        float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
        float t = 1.0 - smoothstep(-spread, spread, d);
        return t * t;
      }
      void main() {
        // A wide soft shadow, and a tighter, darker one near the body.
        float wide = falloff(at, blur);
        float tight = falloff(at - vec2(0.0, blur * 0.12), blur * 0.42);
        gl_FragColor = vec4(0.0, 0.0, 0.0, wide * 0.34 + tight * 0.26);
      }`,
  });
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.name = "device-shadow";
  mesh.renderOrder = -1;
  mesh.visible = false;
  const right = new Vector3();
  const up = new Vector3();
  const corner = new Vector3();
  return {
    mesh,
    update(device: Object3D) {
      device.updateWorldMatrix(true, true);
      // The outline in the device's own roll, so a tilted phone gets a tilted shadow. Upright when
      // the device points at the viewer and has no roll to speak of.
      device.matrixWorld.extractBasis(right, up, corner);
      const roll = Math.hypot(up.x, up.y) >= Math.hypot(right.x, right.y)
        ? Math.atan2(-up.x, up.y)
        : Math.atan2(right.y, right.x);
      const cosine = Math.cos(roll);
      const sine = Math.sin(roll);
      let [minX, minY, maxX, maxY, back] = [Infinity, Infinity, -Infinity, -Infinity, Infinity];
      device.traverseVisible((object) => {
        if (!(object instanceof Mesh) || object.name === "screen-glass") return;
        // Displays lie within the body; a folding one's box would reach far outside it.
        if (!Array.isArray(object.material) && !object.material.toneMapped) return;
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        const box: Box3 = object.geometry.boundingBox;
        for (let i = 0; i < 8; i++) {
          corner.set(
            i & 1 ? box.max.x : box.min.x,
            i & 2 ? box.max.y : box.min.y,
            i & 4 ? box.max.z : box.min.z,
          );
          corner.applyMatrix4(object.matrixWorld);
          const x = corner.x * cosine + corner.y * sine;
          const y = corner.y * cosine - corner.x * sine;
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
          back = Math.min(back, corner.z);
        }
      });
      mesh.visible = maxX > minX && maxY > minY;
      if (!mesh.visible) return;
      const width = maxX - minX;
      const height = maxY - minY;
      const x = (minX + maxX) / 2;
      const y = (minY + maxY) / 2;
      // The framing leaves about 6% around the device: the blur ends inside it.
      const reach = Math.max(width, height) * 0.075;
      blur.value = reach;
      half.value.set(width / 2, height / 2);
      plane.value.set(width + reach * 2.2, height + reach * 2.2);
      mesh.scale.set(plane.value.x, plane.value.y, 1);
      mesh.rotation.z = roll;
      mesh.position.set(
        x * cosine - y * sine,
        x * sine + y * cosine - reach * 0.32,
        back - reach * 0.2,
      );
    },
    dispose() {
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

const ignoreRaycast = () => {};

/** Reflections only: black under additive blending, so glass never darkens or tints what is below. */
export function createReflectionMaterial(roughness = 0.05) {
  return new MeshPhysicalMaterial({
    color: 0x000000,
    metalness: 0,
    roughness,
    ior: 1.5,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
}

/**
 * The cover glass over a live display, as a child of its mesh. It fades out as the display faces
 * the viewer, so text stays crisp, and never answers a raycast. `geometry` is given when the caller
 * keeps deforming it (the folding inner screen); otherwise the glass owns a copy.
 */
export function addScreenGlass(display: Mesh, lift: number, geometry?: BufferGeometry) {
  const owned = geometry ? null : display.geometry.clone();
  const surface = geometry ?? owned!;
  if (!surface.hasAttribute("normal")) surface.computeVertexNormals();
  const material = createReflectionMaterial();
  // As reflective as glass straight on, but held back at grazing angles, where a mirror-bright
  // sheet would hide the screen.
  material.ior = 1.9;
  material.specularIntensity = 0.42;
  material.opacity = 0.45;
  // Judged per pixel, so each leaf of a folding screen fades by its own angle.
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `float glassTilt = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
      diffuseColor.a *= mix(0.06, 1.0, smoothstep(0.0, 0.18, glassTilt));
      #include <opaque_fragment>`,
    );
  };
  material.customProgramCacheKey = () => "volt-screen-glass";
  const glass = new Mesh(surface, material);
  glass.name = "screen-glass";
  glass.raycast = ignoreRaycast;
  glass.renderOrder = 2;
  const normal = new Vector3().fromBufferAttribute(surface.getAttribute("normal"), 0).normalize();
  if (normal.lengthSq() < 0.5) normal.set(0, 0, 1);
  glass.position.copy(normal).multiplyScalar(lift);
  display.add(glass);
  return {
    dispose() {
      display.remove(glass);
      owned?.dispose();
      material.dispose();
    },
  };
}

/** Sharper authored textures at grazing angles. The materials themselves stay as authored. */
export function sharpenModelTextures(root: Object3D, renderer: WebGLRenderer) {
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  root.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture) || value.anisotropy >= anisotropy) continue;
        value.anisotropy = anisotropy;
        value.needsUpdate = true;
      }
    }
  });
}
