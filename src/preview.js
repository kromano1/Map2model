// three.js preview of the generated parts.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const SMOOTH = /^(terrain|band|green|sand|water)/;

export class Preview {
  constructor(container) {
    this.container = container;
    this.renderer = null;
    this.meshes = new Map();
  }

  init() {
    if (this.renderer) return;
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }));
    r.setPixelRatio(Math.min(2, window.devicePixelRatio));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.prepend(r.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f86, 1.5));
    this.sun = new THREE.DirectionalLight(0xffffff, 2.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun, this.sun.target);
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.plate = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: 0x9aa09a, roughness: 1, transparent: true, opacity: 0.35 }),
    );
    this.plate.receiveShadow = true;
    this.plate.position.z = -0.05;
    this.scene.add(this.plate);
    new ResizeObserver(() => this.resize()).observe(this.container);
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => this.resize());
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      if (!this.container.offsetParent) return; // hidden tab
      this.controls.update();
      r.render(this.scene, this.camera);
    };
    loop();
  }

  resize() {
    if (!this.renderer) return;
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setClearColor(matchMedia('(prefers-color-scheme: dark)').matches ? 0x15191a : 0xeceee8);
  }

  /** @param {{id:string,label:string,color:string,mesh:{pos:Float32Array,idx:Uint32Array}}[]} parts */
  show(parts, stats) {
    this.init();
    this.container.querySelector('.empty')?.remove();
    for (const m of this.meshes.values()) {
      m.geometry.dispose();
      m.material.dispose();
      this.group.remove(m);
    }
    this.meshes.clear();
    for (const p of parts) {
      let g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.mesh.pos, 3));
      g.setIndex(new THREE.BufferAttribute(p.mesh.idx, 1));
      g = toCreasedNormals(g, SMOOTH.test(p.id) ? Math.PI / 4 : Math.PI / 8);
      const mat = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.82, metalness: 0, polygonOffset: true, polygonOffsetFactor: p.id === 'terrain' ? 1 : 0 });
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
      this.meshes.set(p.id, mesh);
    }
    this.size = Math.max(stats.widthMM, stats.heightMM);
    this.maxZ = stats.maxZ;
    this.applyPlate();
    const s = this.size;
    this.sun.position.set(-s * 0.6, -s * 0.9, s * 1.4);
    Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: s * 4 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.view('angle');
  }

  /** Printer bed under the model ({w, d} in mm), or null for a plain plate. */
  setBed(bed) {
    const next = bed && bed.w > 0 && bed.d > 0 ? bed : null;
    const changed = next?.w !== this.bed?.w || next?.d !== this.bed?.d || next?.towerRoom !== this.bed?.towerRoom;
    this.bed = next;
    this.applyPlate();
    if (changed) this.view('angle');
  }

  applyPlate() {
    if (!this.plate || !this.size) return;
    this.bedEdge?.removeFromParent();
    this.bedEdge = null;
    this.towerZone?.removeFromParent();
    this.towerZone = null;
    if (this.bed) {
      // the model is centred in front of the prime tower strip, so the bed
      // extends further back (+y) by the strip's depth
      const tower = this.bed.towerRoom ?? 0;
      this.plate.scale.set(this.bed.w, this.bed.d, 1);
      this.plate.position.y = tower / 2;
      this.plate.material.opacity = 0.55;
      if (tower) {
        const zone = new THREE.Mesh(
          new THREE.PlaneGeometry(this.bed.w - 10, tower - 5),
          new THREE.MeshBasicMaterial({ color: 0xe0a030, transparent: true, opacity: 0.28, depthWrite: false }),
        );
        zone.position.set(0, tower / 2 + this.bed.d / 2 - tower / 2 - 2.5, 0.03);
        this.scene.add(zone);
        this.towerZone = zone;
      }
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(this.bed.w, this.bed.d)),
        new THREE.LineBasicMaterial({ color: 0x2f7d5b }),
      );
      edge.position.set(0, tower / 2, 0.02);
      this.scene.add(edge);
      this.bedEdge = edge;
    } else {
      this.plate.position.y = 0;
      this.plate.scale.set(this.size * 1.3, this.size * 1.3, 1);
      this.plate.material.opacity = 0.35;
    }
  }

  setColor(id, color) {
    this.meshes.get(id)?.material.color.set(color);
  }

  setVisible(id, visible) {
    const m = this.meshes.get(id);
    if (m) m.visible = visible;
  }

  /** The current view as a PNG blob, or null before anything is shown. */
  snapshot() {
    if (!this.renderer || !this.size) return Promise.resolve(null);
    this.renderer.render(this.scene, this.camera);
    return new Promise((done) => this.renderer.domElement.toBlob(done, 'image/png'));
  }

  view(kind) {
    if (!this.renderer || !this.size) return;
    // frame the printer bed too, so you can see how the model sits on it
    const s = this.bed ? Math.max(this.size, this.bed.w, this.bed.d) * 1.35 : this.size;
    this.controls.target.set(0, 0, this.maxZ / 4);
    if (kind === 'top') this.camera.position.set(0, -0.001, s * 2.6);
    else if (kind === 'front') this.camera.position.set(0, -s * 1.7, this.maxZ + s * 0.12);
    else this.camera.position.set(s * 0.35, -s * 1.15, s * 0.95);
    this.controls.update();
  }
}
