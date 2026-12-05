// Three.js viewer for the tile. Z is up, units are millimetres.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const FILAMENT_COLORS = {
  bone: { name: 'Bone white', hex: '#ece5d6' },
  jade: { name: 'Jade', hex: '#3d7d6b' },
  clay: { name: 'Clay', hex: '#c46a43' },
  slate: { name: 'Slate', hex: '#3a4646' },
  sand: { name: 'Sand', hex: '#d8b779' },
};

export function createViewer(host, { autoRotate = false, bed = true, background = null, interactive = true, fov = 32 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  host.appendChild(renderer.domElement);
  renderer.domElement.style.touchAction = 'none';

  const scene = new THREE.Scene();
  if (background) scene.background = new THREE.Color(background);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;

  const camera = new THREE.PerspectiveCamera(fov, 1, 1, 2000);
  camera.up.set(0, 0, 1);
  camera.position.set(70, -150, 120);

  const key = new THREE.DirectionalLight(0xfff4e6, 2.4);
  key.position.set(-60, -80, 160);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 500 });
  key.shadow.bias = -0.0004;
  key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xcfe6ff, 0.6);
  rim.position.set(120, 140, 60);
  scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xfbf6ee, 0x8a7f6c, 0.45));

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200), new THREE.ShadowMaterial({ opacity: 0.16 }));
  ground.receiveShadow = true;
  ground.position.z = -0.01;
  scene.add(ground);

  let bedGroup = null;
  if (bed) {
    bedGroup = new THREE.Group();
    const size = 180;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ color: 0x2b3334, roughness: 0.65, metalness: 0.1, transparent: true, opacity: 0.08 }));
    plate.position.z = -0.05;
    plate.receiveShadow = true;
    bedGroup.add(plate);
    const grid = new THREE.GridHelper(size, 18, 0x7d8783, 0x9aa39f);
    grid.rotation.x = Math.PI / 2;
    grid.material.transparent = true;
    grid.material.opacity = 0.22;
    bedGroup.add(grid);
    scene.add(bedGroup);
  }

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 60;
  controls.maxDistance = 420;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.autoRotate = autoRotate;
  controls.autoRotateSpeed = 0.8;
  controls.enabled = interactive;

  const material = new THREE.MeshStandardMaterial({ color: FILAMENT_COLORS.bone.hex, roughness: 0.62, metalness: 0.0 });
  // A faint layer-line texture makes it read as a real print
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying float vZ;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvZ = (modelMatrix * vec4(position,1.0)).z;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vZ;').replace('#include <dithering_fragment>', '#include <dithering_fragment>\nfloat ll = smoothstep(0.35, 0.5, abs(fract(vZ / 0.2) - 0.5));\ngl_FragColor.rgb *= 1.0 - 0.05 * ll;');
  };
  let mesh = null;
  let fitted = false;
  let lastTile = null, lastZoom = 1, userMoved = false;
  controls.addEventListener('start', () => { userMoved = true; });

  function setTile(tile, { refit = false, zoom = 1 } = {}) {
    const g = mergeGeometries(tile.parts.map((p) => p.geometry), false);
    g.computeVertexNormals();
    if (!mesh) {
      mesh = new THREE.Mesh(g, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
    } else {
      mesh.geometry.dispose();
      mesh.geometry = g;
    }
    lastTile = tile;
    if (!fitted || refit) { lastZoom = zoom; userMoved = false; fit(tile, zoom); fitted = true; }
    controls.update();
    renderer.render(scene, camera); // draw now, even if animation frames are paused
  }

  function fit(tile, zoom = 1) {
    const o = tile.options;
    const r = Math.hypot(o.width, o.depth) / 2;
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const dist = Math.max(r / t, r / (t * Math.max(0.3, camera.aspect))) * 0.98 / zoom;
    const dir = new THREE.Vector3(0.18, -0.78, 0.6).normalize();
    controls.target.set(0, 0, 2);
    camera.position.copy(dir.multiplyScalar(dist));
    controls.update();
  }

  function setColor(hex) { material.color.set(hex); }

  function resize() {
    const r = host.getBoundingClientRect();
    const w = Math.max(1, r.width), h = Math.max(1, r.height);
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + 'px';
    renderer.domElement.style.height = h + 'px';
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (lastTile && !userMoved) fit(lastTile, lastZoom);
  }
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  let raf = 0, running = true;
  const io = new IntersectionObserver(([e]) => { running = e.isIntersecting; if (running && !raf) loop(); });
  io.observe(host);
  function loop() {
    if (!running) { raf = 0; return; }
    controls.update();
    renderer.render(scene, camera);
    raf = requestAnimationFrame(loop);
  }
  loop();

  return {
    setTile, setColor, controls, camera,
    view(name) {
      userMoved = true;
      const d = camera.position.length();
      const dirs = { top: [0, -0.001, 1], front: [0, -1, 0.35], angle: [0.18, -0.78, 0.6] };
      const v = new THREE.Vector3(...(dirs[name] || dirs.angle)).normalize().multiplyScalar(d);
      camera.position.copy(v);
      controls.update();
    },
    snapshot() { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    showBed(v) { if (bedGroup) bedGroup.visible = v; },
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); renderer.dispose(); renderer.domElement.remove(); },
  };
}
